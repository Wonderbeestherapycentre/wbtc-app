import { and, eq, inArray, lt } from "drizzle-orm";
import { db } from "./db";
import { childTherapies, sessions } from "./db/schema";

/**
 * Absent credit (carried forward until used).
 *
 * A child's ABSENT session earns a credit equal to its fee when:
 *   - the therapy is billed per session (paymentType "SESSION"; monthly therapies stay flat),
 *   - it was NOT rescheduled (rescheduleTo is null — no make-up session was given),
 *   - it is not itself a make-up session (rescheduleFrom is null — those are never billed).
 * EXCUSED sessions earn no credit.
 *
 * Ledger, per child, month by month:
 *   - credits earned in month P become available from month P+1,
 *   - each month's bill uses as much available credit as it can (never more than the bill),
 *   - whatever is left (no bill that month, or a smaller bill) carries to the next month,
 *   - oldest credit is used first. Every absence is deducted exactly once.
 *
 * A period's bill includes the credit applied to month M when the period contains the 1st of M,
 * so whole-month views get each month's credit once and nothing is counted twice.
 *
 * Session dates are stored as IST wall time in UTC fields, so months are read with UTC getters.
 */

export type AbsentCreditLine = {
    /** Month the absences happened in, "YYYY-MM". */
    month: string;
    /** Month whose bill this credit reduces, "YYYY-MM". */
    appliedTo: string;
    therapyId: string;
    therapyName: string;
    /** Absent sessions behind this line. */
    count: number;
    fee: number;
    /** Amount deducted (can be less than count × fee when only part fit into the bill). */
    amount: number;
    /** True when only part of this credit fit; the rest carries to a later month. */
    partial: boolean;
};

export type AbsentCredit = { total: number; lines: AbsentCreditLine[] };

const monthOf = (d: Date) => `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
const addMonth = (month: string, n: number) => {
    const [y, m] = month.split("-").map(Number);
    return monthOf(new Date(Date.UTC(y, m - 1 + n, 1)));
};

/** Months whose 1st falls inside the period "YYYY-MM-DD".."YYYY-MM-DD" (inclusive). */
export function monthsStartingIn(startKey: string, endKey: string): string[] {
    const out: string[] = [];
    if (!startKey || !endKey || endKey < startKey) return out;
    let month = startKey.slice(0, 7);
    if (startKey.slice(8, 10) !== "01") month = addMonth(month, 1);
    for (let i = 0; i < 600 && `${month}-01` <= endKey; i++) {
        out.push(month);
        month = addMonth(month, 1);
    }
    return out;
}

type Earned = { month: string; therapyId: string; therapyName: string; fee: number; count: number; remaining: number };

/**
 * Runs the ledger for each child up to and including `untilMonth`.
 * Returns, per child, the credit applied to each month (only months with credit).
 */
export async function getAbsentCreditLedger(
    childIds: string[],
    untilMonth: string,
    therapyId?: string,
): Promise<Map<string, Map<string, AbsentCredit>>> {
    const result = new Map<string, Map<string, AbsentCredit>>();
    if (childIds.length === 0) return result;

    const [y, m] = untilMonth.split("-").map(Number);
    const until = new Date(Date.UTC(y, m, 1)); // exclusive: start of the month after untilMonth

    const conditions = [inArray(sessions.childId, childIds), lt(sessions.date, until)];
    if (therapyId && therapyId !== "ALL") conditions.push(eq(sessions.therapyId, therapyId));

    const [rows, customFees] = await Promise.all([
        db.query.sessions.findMany({
            where: and(...conditions),
            columns: { childId: true, therapyId: true, date: true, attendance: true, rescheduleFrom: true, rescheduleTo: true },
            with: { therapy: { columns: { name: true, chargePerSession: true, paymentType: true } } },
        }),
        db.query.childTherapies.findMany({
            where: inArray(childTherapies.childId, childIds),
            columns: { childId: true, therapyId: true, feePerSession: true },
        }),
    ]);

    // Per child: bill per month (same rules as the fee pages) and credits earned per month.
    type ChildBook = { bills: Map<string, number>; earned: Map<string, Earned[]>; monthlyBilled: Set<string> };
    const books = new Map<string, ChildBook>();
    const book = (childId: string) => {
        let b = books.get(childId);
        if (!b) {
            b = { bills: new Map(), earned: new Map(), monthlyBilled: new Set() };
            books.set(childId, b);
        }
        return b;
    };

    for (const s of rows) {
        if (s.rescheduleFrom) continue; // make-up sessions are never billed and earn no credit
        const b = book(s.childId);
        const month = monthOf(s.date);
        const custom = customFees.find((c) => c.childId === s.childId && c.therapyId === s.therapyId);
        const fee = Number(custom?.feePerSession ?? s.therapy.chargePerSession ?? 0);
        const monthly = s.therapy.paymentType === "MONTH";

        // Bill
        if (monthly) {
            const key = `${s.therapyId}|${month}`;
            if (!b.monthlyBilled.has(key)) {
                b.monthlyBilled.add(key);
                b.bills.set(month, (b.bills.get(month) ?? 0) + fee);
            }
        } else {
            b.bills.set(month, (b.bills.get(month) ?? 0) + fee);
        }

        // Credit earned
        if (!monthly && fee > 0 && s.attendance === "ABSENT" && !s.rescheduleTo) {
            const list = b.earned.get(month) ?? [];
            let e = list.find((x) => x.therapyId === s.therapyId && x.fee === fee);
            if (!e) {
                e = { month, therapyId: s.therapyId, therapyName: s.therapy.name, fee, count: 0, remaining: 0 };
                list.push(e);
                b.earned.set(month, list);
            }
            e.count += 1;
            e.remaining += fee;
        }
    }

    for (const [childId, b] of books) {
        const earnedMonths = [...b.earned.keys()].sort();
        if (earnedMonths.length === 0) continue;

        const applied = new Map<string, AbsentCredit>();
        const pool: Earned[] = []; // oldest first
        let month = addMonth(earnedMonths[0], 1);
        for (let i = 0; i < 600 && month <= untilMonth; i++) {
            // Credits earned last month become available now.
            for (const e of b.earned.get(addMonth(month, -1)) ?? []) pool.push(e);

            let room = b.bills.get(month) ?? 0;
            const credit: AbsentCredit = { total: 0, lines: [] };
            for (const e of pool) {
                if (room <= 0) break;
                if (e.remaining <= 0) continue;
                const use = Math.min(e.remaining, room);
                e.remaining -= use;
                room -= use;
                credit.total += use;
                credit.lines.push({
                    month: e.month,
                    appliedTo: month,
                    therapyId: e.therapyId,
                    therapyName: e.therapyName,
                    count: e.count,
                    fee: e.fee,
                    amount: use,
                    partial: use < e.count * e.fee,
                });
            }
            if (credit.total > 0) applied.set(month, credit);
            month = addMonth(month, 1);
        }
        if (applied.size) result.set(childId, applied);
    }

    return result;
}

/** Absent credit per child applied to the bills of months starting in the period. */
export async function getAbsentCredits(
    childIds: string[],
    startKey: string,
    endKey: string,
    therapyId?: string,
): Promise<Map<string, AbsentCredit>> {
    const result = new Map<string, AbsentCredit>();
    const months = monthsStartingIn(startKey, endKey);
    if (childIds.length === 0 || months.length === 0) return result;

    const ledger = await getAbsentCreditLedger(childIds, months[months.length - 1], therapyId);
    for (const [childId, perMonth] of ledger) {
        const credit: AbsentCredit = { total: 0, lines: [] };
        for (const month of months) {
            const c = perMonth.get(month);
            if (!c) continue;
            credit.total += c.total;
            credit.lines.push(...c.lines);
        }
        if (credit.total > 0) result.set(childId, credit);
    }
    return result;
}

/** "OT" style short name, same as the fee pages use. */
export const therapyShortName = (name: string) =>
    name.split(" ").map((w) => w[0]).join("").toUpperCase();

/** "2026-10" → "Oct". */
export const monthShort = (month: string) =>
    new Date(`${month}-01T00:00:00Z`).toLocaleString("en-IN", { month: "short", timeZone: "UTC" });
