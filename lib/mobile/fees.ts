import { and, asc, desc, eq, gte, inArray, lte } from "drizzle-orm";
import { db } from "@/lib/db";
import { children, childTherapies, payments, sessions } from "@/lib/db/schema";
import type { MobileUser } from "./auth";
import { todayIST, wallDayEnd, wallDayStart } from "./data";
import { getAbsentCreditLedger, getAbsentCredits } from "@/lib/absent-credit";
import { EMPTY_PREVIOUS_DUES, getPreviousDues } from "@/lib/previous-dues";

/**
 * Parent fee report for one month — same rules as the website's
 * fetchChildFeeDetails / fetchChildrenFeeSummary:
 *   - fee per session = child's custom fee for that therapy, else the therapy's default charge
 *   - "MONTH" therapies are charged once per calendar month, not per session
 *   - billed  = every session in the period
 *   - attended fee = PRESENT sessions only
 *   - everything up to the month's end counts: months before it are added in (lib/previous-dues.ts),
 *     so netBilled / paid / pending are the same totals the website shows for that end date
 */

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

export function isMonth(value: string) {
    return MONTH.test(value);
}

function monthRange(month: string) {
    const [y, m] = month.split("-").map(Number);
    const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
    return { from: `${month}-01`, to: `${month}-${String(last).padStart(2, "0")}` };
}

export async function getParentFees(user: MobileUser, month = todayIST().slice(0, 7)) {
    const { from, to } = monthRange(month);

    const kids = await db.query.children.findMany({
        where: and(eq(children.parentId, user.id), eq(children.status, "ACTIVE")),
        orderBy: [asc(children.name)],
        columns: { id: true, name: true, caseNumber: true },
    });
    const kidIds = kids.map((k) => k.id);
    if (kidIds.length === 0) return { month, totalDue: 0, totalPaid: 0, totalBilled: 0, children: [] };

    const [sessionRows, paymentRows, customFees, credits, previous] = await Promise.all([
        db.query.sessions.findMany({
            where: and(
                inArray(sessions.childId, kidIds),
                gte(sessions.date, wallDayStart(from)),
                lte(sessions.date, wallDayEnd(to)),
            ),
            orderBy: [desc(sessions.date)],
            with: {
                therapy: { columns: { id: true, name: true, chargePerSession: true, paymentType: true } },
                therapist: { columns: { id: true, name: true } },
            },
        }),
        db.query.payments.findMany({
            where: and(inArray(payments.childId, kidIds), gte(payments.date, from), lte(payments.date, to)),
            orderBy: [desc(payments.date)],
        }),
        db.query.childTherapies.findMany({ where: inArray(childTherapies.childId, kidIds) }),
        // Previous month's absent sessions are deducted from this month's bill.
        getAbsentCredits(kidIds, from, to),
        // Bills / payments / absent credits from every month before this one.
        getPreviousDues(kidIds, wallDayStart(from)),
    ]);

    const report = kids.map((kid) => {
        const credit = credits.get(kid.id);
        const absentCredit = credit?.total ?? 0;
        const prev = previous.get(kid.id) ?? EMPTY_PREVIOUS_DUES;
        const feeFor = (therapyId: string, defaultCharge: string | null) => {
            const custom = customFees.find((c) => c.childId === kid.id && c.therapyId === therapyId);
            return Number(custom?.feePerSession ?? defaultCharge ?? 0);
        };

        const billedMonths = new Set<string>();
        const attendedMonths = new Set<string>();
        let billed = 0;
        let attendedFee = 0;
        const counts = { present: 0, absent: 0, excused: 0, unmarked: 0 };

        const kidSessions = sessionRows
            .filter((s) => s.childId === kid.id)
            .map((s) => {
                const wall = s.date.toISOString();
                const perSession = feeFor(s.therapyId, s.therapy.chargePerSession);
                const monthly = s.therapy.paymentType === "MONTH";
                const key = `${s.therapyId}|${wall.slice(0, 7)}`;
                // Rescheduled sessions (replacing a missed one) are not billed; the original is.
                const billable = !s.rescheduleFrom;

                if (billable && (!monthly || !billedMonths.has(key))) {
                    billedMonths.add(key);
                    billed += perSession;
                }

                let fee = 0;
                if (s.attendance === "PRESENT") {
                    counts.present++;
                    if (billable && (!monthly || !attendedMonths.has(key))) {
                        attendedMonths.add(key);
                        fee = perSession;
                        attendedFee += fee;
                    }
                } else if (s.attendance === "ABSENT") counts.absent++;
                else if (s.attendance === "EXCUSED") counts.excused++;
                else counts.unmarked++;

                return {
                    id: s.id,
                    date: wall.slice(0, 10),
                    time: wall.slice(11, 16),
                    status: s.status ?? "SCHEDULED",
                    attendance: s.attendance ?? null,
                    therapy: { id: s.therapy.id, name: s.therapy.name },
                    therapist: s.therapist ? { id: s.therapist.id, name: s.therapist.name } : null,
                    feePerSession: perSession,
                    monthly,
                    fee,
                };
            });

        const kidPayments = paymentRows
            .filter((p) => p.childId === kid.id)
            .map((p) => ({ id: p.id, date: p.date, amount: Number(p.amount), mode: p.mode, remarks: p.remarks }));
        const paid = kidPayments.reduce((sum, p) => sum + p.amount, 0);

        return {
            child: kid,
            summary: {
                totalSessions: kidSessions.length,
                ...counts,
                billed,
                /** Previous month's absent sessions deducted from this bill. */
                absentCredit,
                absentCreditLines: (credit?.lines ?? []).map((l) => ({
                    month: l.month,
                    therapy: l.therapyName,
                    count: l.count,
                    fee: l.fee,
                    amount: l.amount,
                    partial: l.partial,
                })),
                /** Earlier months' absent sessions (already deducted from earlier bills), oldest first. */
                previousAbsentCreditLines: prev.months.flatMap((m) =>
                    m.credits.map((l) => ({
                        month: l.month,
                        therapy: l.therapyName,
                        count: l.count,
                        fee: l.fee,
                        amount: l.amount,
                        partial: l.partial,
                    })),
                ),
                /** Everything billed before this month (after absent credits). */
                previousBilled: prev.billed,
                /** Everything paid before this month. */
                previousPaid: prev.paid,
                /** This month's bill after the absent credit. */
                monthBilled: billed - absentCredit,
                /** Payments made this month (the payment list). */
                monthPaid: paid,
                /** Total bill up to this month's end: this month + everything before. */
                netBilled: billed - absentCredit + prev.billed,
                attendedFee,
                /** Paid up to this month's end: this month + everything before. */
                paid: paid + prev.paid,
                pending: billed - absentCredit + prev.billed - paid - prev.paid,
            },
            sessions: kidSessions,
            payments: kidPayments,
        };
    });

    return {
        month,
        totalBilled: report.reduce((s, r) => s + r.summary.billed, 0),
        /** Total bill up to the month's end (this month after absent credit + every earlier month). */
        totalNetBilled: report.reduce((s, r) => s + r.summary.netBilled, 0),
        totalAbsentCredit: report.reduce((s, r) => s + r.summary.absentCredit, 0),
        totalPaid: report.reduce((s, r) => s + r.summary.paid, 0),
        totalDue: report.reduce((s, r) => s + r.summary.pending, 0),
        children: report,
    };
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Parent outstanding balance across every month up to the current one.
 * Fees per month use the same rules as getParentFees. Payments form one pool
 * per child that settles the oldest months first (an extra payment in one month
 * reduces the dues of earlier/later months), so the total is
 * "everything billed − everything paid".
 *   - previousDue = what is still unpaid from months before the current month
 *   - currentDue  = what is still unpaid from the current month
 *   - credit      = money paid beyond everything billed so far
 */
export async function getParentOutstanding(user: MobileUser) {
    const currentMonth = todayIST().slice(0, 7);
    const { to } = monthRange(currentMonth);

    const kids = await db.query.children.findMany({
        where: and(eq(children.parentId, user.id), eq(children.status, "ACTIVE")),
        orderBy: [asc(children.name)],
        columns: { id: true, name: true, caseNumber: true },
    });
    const empty = { currentMonth, previousDue: 0, currentDue: 0, totalOutstanding: 0, credit: 0, pendingMonths: 0 };
    const kidIds = kids.map((k) => k.id);
    if (kidIds.length === 0) return { ...empty, children: [] };

    const [sessionRows, paymentRows, customFees] = await Promise.all([
        db.query.sessions.findMany({
            where: and(inArray(sessions.childId, kidIds), lte(sessions.date, wallDayEnd(to))),
            columns: { id: true, childId: true, therapyId: true, date: true, attendance: true, rescheduleFrom: true, rescheduleTo: true },
            with: { therapy: { columns: { chargePerSession: true, paymentType: true } } },
        }),
        db.query.payments.findMany({
            where: and(inArray(payments.childId, kidIds), lte(payments.date, to)),
            columns: { childId: true, date: true, amount: true },
        }),
        db.query.childTherapies.findMany({ where: inArray(childTherapies.childId, kidIds) }),
    ]);
    const ledger = await getAbsentCreditLedger(kidIds, currentMonth);

    const report = kids.map((kid) => {
        type MonthRow = {
            month: string;
            billed: number;
            /** Previous month's absent sessions deducted from this month's bill. */
            absentCredit: number;
            paid: number;
            due: number;
            sessions: number;
            present: number;
            absent: number;
        };
        const months = new Map<string, MonthRow>();
        const row = (month: string) => {
            let r = months.get(month);
            if (!r) {
                r = { month, billed: 0, absentCredit: 0, paid: 0, due: 0, sessions: 0, present: 0, absent: 0 };
                months.set(month, r);
            }
            return r;
        };

        const billedKeys = new Set<string>();
        for (const s of sessionRows) {
            if (s.childId !== kid.id) continue;
            const month = s.date.toISOString().slice(0, 7);
            const r = row(month);
            r.sessions++;
            if (s.attendance === "PRESENT") r.present++;
            else if (s.attendance === "ABSENT") r.absent++;

            if (s.rescheduleFrom) continue; // rescheduled sessions are not billed (the original is)
            const custom = customFees.find((c) => c.childId === kid.id && c.therapyId === s.therapyId);
            const perSession = Number(custom?.feePerSession ?? s.therapy.chargePerSession ?? 0);
            const key = `${s.therapyId}|${month}`;
            if (s.therapy.paymentType !== "MONTH" || !billedKeys.has(key)) {
                billedKeys.add(key);
                r.billed += perSession;
            }
        }

        // Absent credit applied per month (carried forward until used — lib/absent-credit.ts).
        for (const [month, c] of ledger.get(kid.id) ?? []) row(month).absentCredit += c.total;

        let pool = 0;
        for (const p of paymentRows) {
            if (p.childId !== kid.id) continue;
            const amount = Number(p.amount);
            row(String(p.date).slice(0, 7)).paid += amount;
            pool += amount;
        }

        // Settle the oldest months first.
        const ordered = [...months.values()].sort((a, b) => a.month.localeCompare(b.month));
        for (const r of ordered) {
            // Bill after the previous month's absent credit; extra credit carries forward like a payment.
            const net = r.billed - r.absentCredit;
            if (net < 0) pool += -net;
            const owed = Math.max(net, 0);
            const applied = Math.min(Math.max(pool, 0), owed);
            pool -= applied;
            r.billed = round2(r.billed);
            r.absentCredit = round2(r.absentCredit);
            r.paid = round2(r.paid);
            r.due = round2(owed - applied);
        }

        const previous = ordered.filter((r) => r.month < currentMonth);
        const current = ordered.find((r) => r.month === currentMonth);
        const previousDue = round2(previous.reduce((s, r) => s + r.due, 0));
        const currentDue = current?.due ?? 0;
        const pending = previous.filter((r) => r.due > 0);

        return {
            child: kid,
            previousDue,
            currentDue,
            totalOutstanding: round2(previousDue + currentDue),
            credit: round2(Math.max(pool, 0)),
            pendingMonths: pending.length,
            oldestPendingMonth: pending[0]?.month ?? null,
            // Newest first, for the list.
            months: previous.reverse(),
        };
    });

    const sum = (pick: (r: (typeof report)[number]) => number) => round2(report.reduce((s, r) => s + pick(r), 0));
    return {
        ...empty,
        previousDue: sum((r) => r.previousDue),
        currentDue: sum((r) => r.currentDue),
        totalOutstanding: sum((r) => r.totalOutstanding),
        credit: sum((r) => r.credit),
        pendingMonths: new Set(report.flatMap((r) => r.months.filter((m) => m.due > 0).map((m) => m.month))).size,
        children: report,
    };
}
