import { and, count, eq, inArray, isNotNull, like, type SQL } from "drizzle-orm";
import type { PgTable } from "drizzle-orm/pg-core";
import { db } from "./db";
import {
    assessments,
    childTherapies,
    goals,
    homeProgramSubmissions,
    homePrograms,
    notifications,
    payments,
    sessionNotes,
    sessions,
    staffAttendance,
    children,
} from "./db/schema";

/**
 * Delete rule used across the whole app (web + mobile API):
 * a record that still has other records attached to it cannot be deleted.
 * The user has to delete (or reassign) the attached records first.
 *
 * Each guard returns null when the delete is allowed, or a message listing
 * what is still attached.
 */

type Check = { label: string; table: PgTable; where: SQL };

async function countRows(table: PgTable, where: SQL) {
    const [row] = await db.select({ n: count() }).from(table).where(where);
    return Number(row?.n ?? 0);
}

async function blockMessage(what: string, checks: Check[]) {
    const counts = await Promise.all(checks.map((c) => countRows(c.table, c.where)));
    const attached = checks
        .map((c, i) => ({ label: c.label, n: counts[i] }))
        .filter((c) => c.n > 0)
        .map((c) => `${c.n} ${c.label}`);
    if (attached.length === 0) return null;
    return `Cannot delete this ${what}. It still has ${attached.join(", ")}. Delete those first, then try again.`;
}

export function getUserDeleteBlocker(userId: string) {
    return blockMessage("user", [
        { label: "child(ren) as parent", table: children, where: eq(children.parentId, userId) },
        { label: "therapy assignment(s)", table: childTherapies, where: eq(childTherapies.therapistId, userId) },
        { label: "session(s)", table: sessions, where: eq(sessions.therapistId, userId) },
        { label: "session note(s)", table: sessionNotes, where: eq(sessionNotes.therapistId, userId) },
        { label: "assessment(s)", table: assessments, where: eq(assessments.therapistId, userId) },
        { label: "goal(s)", table: goals, where: eq(goals.therapistId, userId) },
        { label: "home program(s)", table: homePrograms, where: eq(homePrograms.therapistId, userId) },
        { label: "home program report(s)", table: homeProgramSubmissions, where: eq(homeProgramSubmissions.parentId, userId) },
        { label: "attendance record(s)", table: staffAttendance, where: eq(staffAttendance.userId, userId) },
        { label: "sent notification(s)", table: notifications, where: eq(notifications.senderId, userId) },
    ]);
}

export function getChildDeleteBlocker(childId: string) {
    return blockMessage("child", [
        { label: "assigned therapy(ies)", table: childTherapies, where: eq(childTherapies.childId, childId) },
        { label: "session(s)", table: sessions, where: eq(sessions.childId, childId) },
        { label: "session note(s)", table: sessionNotes, where: eq(sessionNotes.childId, childId) },
        { label: "assessment(s)", table: assessments, where: eq(assessments.childId, childId) },
        { label: "goal(s)", table: goals, where: eq(goals.childId, childId) },
        { label: "home program(s)", table: homePrograms, where: eq(homePrograms.childId, childId) },
        { label: "home program report(s)", table: homeProgramSubmissions, where: eq(homeProgramSubmissions.childId, childId) },
        { label: "payment(s)", table: payments, where: eq(payments.childId, childId) },
    ]);
}

export function getTherapyDeleteBlocker(therapyId: string) {
    return blockMessage("therapy", [
        { label: "child assignment(s)", table: childTherapies, where: eq(childTherapies.therapyId, therapyId) },
        { label: "session(s)", table: sessions, where: eq(sessions.therapyId, therapyId) },
        { label: "session note(s)", table: sessionNotes, where: eq(sessionNotes.therapyId, therapyId) },
        { label: "goal(s)", table: goals, where: eq(goals.therapyId, therapyId) },
        { label: "home program(s)", table: homePrograms, where: eq(homePrograms.therapyId, therapyId) },
    ]);
}

export async function getSessionsDeleteBlocker(sessionIds: string[]) {
    // Completed sessions are final (they count toward fees) and cannot be deleted.
    const completed = await countRows(sessions, and(inArray(sessions.id, sessionIds), eq(sessions.status, "COMPLETED"))!);
    if (completed > 0) {
        return sessionIds.length > 1
            ? `Cannot delete: ${completed} of the selected sessions ${completed > 1 ? "are" : "is"} completed. Unselect ${completed > 1 ? "them" : "it"} first.`
            : "Cannot delete a completed session.";
    }
    // An original that was rescheduled keeps the billing; deleting it would make the
    // new (unbilled) session lose its link. Delete the new session first.
    const rescheduled = await countRows(sessions, and(inArray(sessions.id, sessionIds), isNotNull(sessions.rescheduleTo))!);
    if (rescheduled > 0) {
        return sessionIds.length > 1
            ? `Cannot delete: ${rescheduled} of the selected sessions ${rescheduled > 1 ? "were" : "was"} rescheduled to another date. Delete the new session${rescheduled > 1 ? "s" : ""} first or unselect ${rescheduled > 1 ? "them" : "it"}.`
            : "Cannot delete: this session was rescheduled to another date. Delete the new session first.";
    }
    return blockMessage(sessionIds.length > 1 ? "selection" : "session", [
        { label: "session note(s)", table: sessionNotes, where: inArray(sessionNotes.sessionId, sessionIds) },
    ]);
}

export function getGoalDeleteBlocker(goalId: string) {
    // Session notes keep the addressed goal IDs as a JSON text array
    return blockMessage("goal", [
        { label: "session note(s) referencing it", table: sessionNotes, where: like(sessionNotes.goalsAddressed, `%${goalId}%`) },
    ]);
}

export function getHomeProgramDeleteBlocker(programId: string) {
    return blockMessage("home program", [
        { label: "parent report(s)", table: homeProgramSubmissions, where: eq(homeProgramSubmissions.programId, programId) },
    ]);
}
