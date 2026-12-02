import { and, inArray, lt } from "drizzle-orm";
import { db } from "./db";
import { childTherapies, payments, sessions } from "./db/schema";
import { getAbsentCreditLedger, type AbsentCreditLine } from "./absent-credit";

/**
 * Dues carried into a period from everything before it.
 *
 * Same rules as the fee pages and lib/mobile/fees.ts getParentOutstanding:
 *   - bill per month = every session (custom fee, else therapy charge); "MONTH" therapies once per month;
 *     make-up sessions (rescheduleFrom) are not billed,
 *   - each month's bill is reduced by the absent credit applied to it (lib/absent-credit.ts),
 *   - all payments made before the period form one pool that settles the oldest months first.
 *
 * So `total − advance` is exactly "everything billed before the period − everything paid before it",
 * and a period's pending = that + the period's bill − the period's payments, with nothing counted twice.
 *
 * Session dates are stored as IST wall time in UTC fields, so months are read with UTC getters.
 */

export type PreviousDueMonth = {
    /** "YYYY-MM" */
    month: string;
    /** Bill for that month before its absent credit. */
    gross: number;
    /** Absent credit deducted from that month's bill (earlier months' absences). */
    credits: AbsentCreditLine[];
    /** Bill for that month after its absent credit. */
    billed: number;
    /** Part of the bill covered by payments made before the period (oldest months first). */
    paid: number;
    /** Still unpaid. */
    due: number;
};

export type PreviousDues = {
    /** Everything billed before the period (after absent credits). */
    billed: number;
    /** Everything paid before the period. */
    paid: number;
    /** Sum of unpaid amounts from earlier months. */
    total: number;
    /** Money paid before the period beyond everything billed before it (reduces the period's pending). */
    advance: number;
    /** Every earlier month with a bill, oldest first (settled months included). */
    months: PreviousDueMonth[];
};

const round2 = (n: number) => Math.round(n * 100) / 100;
const monthOf = (d: Date) => `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
const prevMonth = (month: string) => {
    const [y, m] = month.split("-").map(Number);
    return monthOf(new Date(Date.UTC(y, m - 2, 1)));
};

export const EMPTY_PREVIOUS_DUES: PreviousDues = { billed: 0, paid: 0, total: 0, advance: 0, months: [] };

/**
 * Previous dues per child for a period starting at `start` — the same Date the caller uses for
 * `sessions.date >= start`, so every session falls on exactly one side. Payments before the
 * period are those dated before `start`'s "YYYY-MM-DD" (as the fee pages filter them).
 * Payments are not tied to a therapy, so this is only meaningful for an all-therapies view.
 */
export async function getPreviousDues(childIds: string[], start: Date): Promise<Map<string, PreviousDues>> {
    const result = new Map<string, PreviousDues>();
    if (childIds.length === 0 || Number.isNaN(start.getTime())) return result;

    const before = start;
    const startKey = start.toISOString().slice(0, 10);
    const startMonth = startKey.slice(0, 7);
    // Absent credit belongs to the period containing the month's 1st (see getAbsentCredits),
    // so credits for months whose 1st is before the period count here.
    const lastCreditMonth = startKey.endsWith("-01") ? prevMonth(startMonth) : startMonth;

    const [sessionRows, paymentRows, customFees, ledger] = await Promise.all([
        db.query.sessions.findMany({
            where: and(inArray(sessions.childId, childIds), lt(sessions.date, before)),
            columns: { childId: true, therapyId: true, date: true, rescheduleFrom: true },
            with: { therapy: { columns: { chargePerSession: true, paymentType: true } } },
        }),
        db.query.payments.findMany({
            where: and(inArray(payments.childId, childIds), lt(payments.date, startKey)),
            columns: { childId: true, amount: true },
        }),
        db.query.childTherapies.findMany({
            where: inArray(childTherapies.childId, childIds),
            columns: { childId: true, therapyId: true, feePerSession: true },
        }),
        getAbsentCreditLedger(childIds, lastCreditMonth),
    ]);

    // Bills per child per month.
    const bills = new Map<string, Map<string, number>>();
    const monthlyBilled = new Set<string>();
    for (const s of sessionRows) {
        if (s.rescheduleFrom) continue;
        const month = monthOf(s.date);
        if (s.therapy.paymentType === "MONTH") {
            const key = `${s.childId}|${s.therapyId}|${month}`;
            if (monthlyBilled.has(key)) continue;
            monthlyBilled.add(key);
        }
        const custom = customFees.find((c) => c.childId === s.childId && c.therapyId === s.therapyId);
        const fee = Number(custom?.feePerSession ?? s.therapy.chargePerSession ?? 0);
        const perMonth = bills.get(s.childId) ?? new Map<string, number>();
        perMonth.set(month, (perMonth.get(month) ?? 0) + fee);
        bills.set(s.childId, perMonth);
    }

    const paidBefore = new Map<string, number>();
    for (const p of paymentRows) paidBefore.set(p.childId, (paidBefore.get(p.childId) ?? 0) + Number(p.amount));

    for (const childId of childIds) {
        const gross = bills.get(childId) ?? new Map<string, number>();
        const perMonth = new Map(gross);
        const creditLines = new Map<string, AbsentCreditLine[]>();
        for (const [month, c] of ledger.get(childId) ?? []) {
            if (month > lastCreditMonth) continue;
            perMonth.set(month, (perMonth.get(month) ?? 0) - c.total);
            creditLines.set(month, c.lines);
        }

        const paid = paidBefore.get(childId) ?? 0;
        let pool = paid;
        let billed = 0;
        const months: PreviousDueMonth[] = [];
        for (const month of [...perMonth.keys()].sort()) {
            const net = perMonth.get(month) ?? 0;
            billed += net;
            // Credit larger than the bill (only possible for a period starting mid-month)
            // carries forward like a payment; the month is still listed for its absent history.
            if (net < 0) pool += -net;
            const applied = net > 0 ? Math.min(Math.max(pool, 0), net) : 0;
            pool -= applied;
            months.push({
                month,
                gross: round2(gross.get(month) ?? 0),
                credits: creditLines.get(month) ?? [],
                billed: round2(net),
                paid: round2(applied),
                due: net > 0 ? round2(net - applied) : 0,
            });
        }

        const total = round2(months.reduce((s, m) => s + m.due, 0));
        const advance = round2(Math.max(pool, 0));
        if (months.length > 0 || paid > 0) {
            result.set(childId, { billed: round2(billed), paid: round2(paid), total, advance, months });
        }
    }
    return result;
}

/** "2026-10" → "Oct 2026". */
export const monthLabel = (month: string) =>
    new Date(`${month}-01T00:00:00Z`).toLocaleString("en-IN", { month: "short", year: "numeric", timeZone: "UTC" });
