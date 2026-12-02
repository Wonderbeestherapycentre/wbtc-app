import { db } from "./db";
import { users, children, therapies, sessions, childTherapies, goals, sessionNotes, homePrograms, homeProgramTasks, staffAttendance, expenses, payments, holidays, notifications, notificationRecipients } from "./db/schema";

import { eq, desc, and, asc, sql, count, gte, lte, ilike, or, inArray } from "drizzle-orm";
import { auth } from "@/auth";
import { convertUTCToIST } from "./utils/timezone";
import { formatDateToLocal } from "./utils";
import { getAbsentCredits, type AbsentCredit } from "./absent-credit";
import { EMPTY_PREVIOUS_DUES, getPreviousDues, type PreviousDues } from "./previous-dues";

// Fetch holidays within optional date range
export async function fetchHolidays(startDate?: Date, endDate?: Date) {
    const session = await auth();
    if (!session?.user) return [];

    const conditions = [] as any[];
    if (startDate) conditions.push(gte(holidays.date, formatDateToLocal(startDate)));
    if (endDate) conditions.push(lte(holidays.date, formatDateToLocal(endDate)));

    const data = await db.query.holidays.findMany({
        where: conditions.length > 0 ? and(...conditions) : undefined,
        orderBy: [asc(holidays.date)],
    });
    return data;
}

export async function fetchUsers() {
    const session = await auth();
    if (!session?.user) return [];

    // Admin sees all? 
    const allUsers = await db.query.users.findMany({
        orderBy: [desc(users.createdAt)],
        with: {
            children: true
        }
    });

    return allUsers.map((u: any) => ({
        id: u.id,
        name: u.name,
        email: u.email,
        role: u.role,
        qualification: u.qualification,
        specialization: u.specialization,
        mobile1: u.mobile1,
        mobile2: u.mobile2,
        address: u.address,
        doj: u.doj,
        endDate: u.endDate,
        status: u.status,
        children: u.children || [] // Include children
    }));
}

export async function fetchUser(id: string) {
    const session = await auth();
    if (!session?.user) return null;

    try {
        const user = await db.query.users.findFirst({
            where: eq(users.id, id),
            with: {
                children: true
            }
        });

        if (!user) return null;

        return {
            id: user.id,
            name: user.name,
            email: user.email,
            role: user.role,
            qualification: user.qualification,
            specialization: user.specialization,
            mobile1: user.mobile1,
            mobile2: user.mobile2,
            address: user.address,
            doj: user.doj,
            endDate: user.endDate,
            status: user.status,
            children: user.children || []
        };
    } catch (error) {
        console.error("Error fetching user:", error);
        return null;
    }
}

export async function fetchChildren(includeInactive = false) {
    const session = await auth();
    if (!session?.user) return [];

    const conditions = [];
    if (!includeInactive) {
        conditions.push(eq(children.status, "ACTIVE"));
    }

    // Role-based restrictions
    if (session.user.role === "PARENT") {
        conditions.push(eq(children.parentId, session.user.id));
    } else if (session.user.role === "THERAPIST") {
        conditions.push(
            sql`EXISTS(
    SELECT 1 FROM "child_therapies" 
                WHERE "child_therapies"."child_id" = ${children.id} 
                AND "child_therapies"."therapist_id" = ${session.user.id}
)`
        );
    }

    const data = await db.query.children.findMany({
        where: and(...conditions),
        orderBy: [asc(children.name)],
        with: {
            parent: true,
            therapyTypes: {
                with: {
                    therapy: true,
                    therapist: true
                }
            }
        }
    });

    return data;
}

export async function fetchChildrenPaginated(page: number, limit: number, includeInactive = true, search = "") {
    const session = await auth();
    if (!session?.user) return { data: [], meta: { total: 0, page: 1, limit: 10, totalPages: 0 } };

    const conditions = [];
    if (!includeInactive) {
        conditions.push(eq(children.status, "ACTIVE"));
    }

    if (session.user.role === "PARENT") {
        conditions.push(eq(children.parentId, session.user.id));
    } else if (session.user.role === "THERAPIST") {
        conditions.push(
            sql`EXISTS(
    SELECT 1 FROM "child_therapies" 
                WHERE "child_therapies"."child_id" = ${children.id} 
                AND "child_therapies"."therapist_id" = ${session.user.id}
)`
        );
    }

    if (search) {
        conditions.push(ilike(children.name, `% ${search}% `));
    }

    // Get Total Count
    const [countResult] = await db
        .select({ count: sql<number>`count(*)` })
        .from(children)
        .where(and(...conditions));
    const totalCount = Number(countResult.count);

    const offset = (page - 1) * limit;

    const data = await db.query.children.findMany({
        where: and(...conditions),
        orderBy: [asc(children.name)],
        limit: limit,
        offset: offset,
        with: {
            parent: true,
            therapyTypes: {
                with: {
                    therapy: true,
                    therapist: true
                }
            }
        }
    });

    return {
        data,
        meta: {
            total: totalCount,
            page: page,
            limit: limit,
            totalPages: Math.ceil(totalCount / limit)
        }
    };
}

export async function fetchChild(id: string) {
    const session = await auth();
    if (!session?.user) return null;

    const child = await db.query.children.findFirst({
        where: eq(children.id, id),
        with: {
            parent: true,
            therapyTypes: {
                with: {
                    therapy: true,
                    therapist: true
                }
            }
        }
    });

    if (session.user.role === "PARENT" && child?.parentId !== session.user.id) {
        return null; // Unauthorized
    }

    return child || null;
}

export async function fetchTherapists() {
    const session = await auth();
    if (!session?.user) return [];

    const therapists = await db.query.users.findMany({
        where: and(eq(users.role, "THERAPIST"), eq(users.status, "ACTIVE")),
        orderBy: [asc(users.name)]
    });

    return therapists;
}

export async function fetchParents() {
    const session = await auth();
    if (!session?.user) return [];

    const parents = await db.query.users.findMany({
        where: and(eq(users.role, "PARENT"), eq(users.status, "ACTIVE")),
        orderBy: [asc(users.name)]
    });

    return parents;
}

export async function fetchTherapies(includeInactive = false) {
    const session = await auth();
    if (!session?.user) return [];

    const conditions = [];
    if (!includeInactive) {
        conditions.push(eq(therapies.status, "ACTIVE"));
    }

    const data = await db.query.therapies.findMany({
        where: and(...conditions),
        orderBy: [asc(therapies.name)]
    });

    return data;
}

export async function fetchSessionById(id: string) {
    const session = await auth();
    if (!session?.user) return null;

    const data = await db.query.sessions.findFirst({
        where: eq(sessions.id, id),
        with: {
            child: true,
            // Never send password hashes to pages (this reaches the edit form).
            therapist: { columns: { passwordHash: false } },
            therapy: true
        }
    });

    if (!data) return null;

    if (session.user.role === "PARENT" && data.child.parentId !== session.user.id) {
        return null; // Unauthorized
    }

    // Dates of the linked sessions (reschedule from / to), for display.
    const linkedIds = [data.rescheduleFrom, data.rescheduleTo].filter((v): v is string => !!v);
    const linked = linkedIds.length
        ? await db.query.sessions.findMany({ where: inArray(sessions.id, linkedIds), columns: { id: true, date: true } })
        : [];
    const linkedDate = (lid: string | null) => {
        const row = lid ? linked.find(l => l.id === lid) : undefined;
        return row ? convertUTCToIST(row.date) : null;
    };

    return {
        ...data,
        date: convertUTCToIST(data.date),
        rescheduleFromDate: linkedDate(data.rescheduleFrom),
        rescheduleToDate: linkedDate(data.rescheduleTo),
    };
}

export async function fetchSessions(startDate?: Date, endDate?: Date, therapistId?: string) {
    const session = await auth();
    if (!session?.user) return [];

    const conditions = [];
    if (startDate) conditions.push(gte(sessions.date, startDate));
    if (endDate) conditions.push(lte(sessions.date, endDate));
    if (therapistId) conditions.push(eq(sessions.therapistId, therapistId));

    const data = await db.query.sessions.findMany({
        where: and(...conditions),
        with: {
            child: true,
            // Never send password hashes to pages (this data reaches client components).
            therapist: { columns: { passwordHash: false } },
            therapy: true
        },
        orderBy: [asc(sessions.date)]
    });

    const sessionsData = data.map((s: any) => ({
        ...s,
        date: convertUTCToIST(s.date)
    }));

    if (session.user.role === "PARENT") {
        return sessionsData.filter((s: any) => s.child.parentId === session.user.id);
    }

    return sessionsData;
}

export async function fetchGoals(childId?: string) {
    const session = await auth();
    if (!session?.user) return [];

    const conditions = [];

    if (childId) {
        conditions.push(eq(goals.childId, childId));
    }

    if (session.user.role === "PARENT") {
        conditions.push(
            sql`EXISTS(
    SELECT 1 FROM "children" 
                WHERE "children"."id" = "goals"."child_id" 
                AND "children"."parent_id" = ${session.user.id}
)`
        );
    } else if (session.user.role === "THERAPIST") {
        if (!childId) {
            conditions.push(eq(goals.therapistId, session.user.id));
        }
    }

    const data = await db.query.goals.findMany({
        where: and(...conditions),
        orderBy: [desc(goals.createdAt)],
        with: {
            child: true,
            therapy: true,
            therapist: true,
        }
    });

    return data.map((g: any) => ({
        ...g,
        startDate: convertUTCToIST(g.startDate),
        endDate: convertUTCToIST(g.endDate),
        createdAt: convertUTCToIST(g.createdAt),
        updatedAt: convertUTCToIST(g.updatedAt)
    }));
}

export async function fetchGoalsPaginated(page: number, limit: number, childId?: string, search?: string, status?: string) {
    const session = await auth();
    if (!session?.user) return { data: [], meta: { total: 0, page: 1, limit: 10, totalPages: 0 } };

    const offset = (page - 1) * limit;
    const conditions = [];

    if (childId) {
        conditions.push(eq(goals.childId, childId));
    }

    if (status && status !== "ALL") {
        conditions.push(eq(goals.status, status as any));
    }

    if (session.user.role === "PARENT") {
        conditions.push(
            sql`EXISTS(
    SELECT 1 FROM "children" 
                WHERE "children"."id" = "goals"."child_id" 
                AND "children"."parent_id" = ${session.user.id}
)`
        );
    } else if (session.user.role === "THERAPIST") {
        // Therapists only ever see their own goals (their therapy) for a child.
        conditions.push(eq(goals.therapistId, session.user.id));
    }

    if (search) {
        conditions.push(
            sql`EXISTS(
    SELECT 1 FROM "children" 
                WHERE "children"."id" = "goals"."child_id" 
                AND "children"."name" ILIKE ${`%${search}%`}
)`
        );
    }

    // Get Total Count
    const countResult = await db
        .select({ value: count() })
        .from(goals)
        .where(and(...conditions));
    const totalCount = Number(countResult[0]?.value || 0);

    const data = await db.query.goals.findMany({
        where: and(...conditions),
        orderBy: [desc(goals.createdAt)],
        limit,
        offset,
        with: {
            child: true,
            therapy: true,
            therapist: true,
        }
    });

    return {
        data: data.map((g: any) => ({
            ...g,
            startDate: convertUTCToIST(g.startDate),
            endDate: convertUTCToIST(g.endDate),
            createdAt: convertUTCToIST(g.createdAt),
            updatedAt: convertUTCToIST(g.updatedAt)
        })),
        meta: {
            total: totalCount,
            page: page,
            limit: limit,
            totalPages: Math.ceil(totalCount / limit)
        }
    };
}

export async function fetchGoalById(id: string) {
    const session = await auth();
    if (!session?.user) return null;

    const goal: any = await db.query.goals.findFirst({
        where: eq(goals.id, id),
        with: {
            child: true,
            therapy: true,
            therapist: true,
        }
    });

    if (!goal) return null;

    // Role-based access control
    if (session.user.role === "THERAPIST" && goal.therapistId !== session.user.id) {
        return null;
    }
    if (session.user.role === "PARENT") {
        const child: any = await db.query.children.findFirst({
            where: eq(children.id, goal.childId),
        });
        if (!child || child.parentId !== session.user.id) return null;
    }

    return {
        ...goal,
        startDate: convertUTCToIST(goal.startDate),
        endDate: convertUTCToIST(goal.endDate),
        createdAt: convertUTCToIST(goal.createdAt),
        updatedAt: convertUTCToIST(goal.updatedAt),
    };
}

export async function fetchGoalChildGroups() {
    const session = await auth();
    if (!session?.user) return [];

    const childConditions = [eq(children.status, "ACTIVE")];

    if (session.user.role === "PARENT") {
        childConditions.push(eq(children.parentId, session.user.id));
    } else if (session.user.role === "THERAPIST") {
        childConditions.push(
            sql`EXISTS(
                SELECT 1 FROM "child_therapies"
                WHERE "child_therapies"."child_id" = ${children.id}
                AND "child_therapies"."therapist_id" = ${session.user.id}
            )`
        );
    }

    // When a therapist views, only count the goals they own.
    const joinCondition = session.user.role === "THERAPIST"
        ? and(eq(goals.childId, children.id), eq(goals.therapistId, session.user.id))
        : eq(goals.childId, children.id);

    const rows = await db
        .select({
            childId: children.id,
            childName: children.name,
            total: sql<number>`count(${goals.id})::int`,
            activeCount: sql<number>`count(${goals.id}) FILTER (WHERE ${goals.status} <> 'ACHIEVED')::int`,
        })
        .from(children)
        .leftJoin(goals, joinCondition)
        .where(and(...childConditions))
        .groupBy(children.id, children.name)
        .orderBy(asc(children.name));

    return rows;
}

export async function fetchSessionNotes() {
    const session = await auth();
    if (!session?.user) return [];

    const conditions = [];

    // Therapists see only their own notes
    if (session.user.role === "THERAPIST") {
        conditions.push(eq(sessionNotes.therapistId, session.user.id));
    } else if (session.user.role === "PARENT") {
        // Parents shouldn't access this, but just in case filter by their children
        conditions.push(sql`${sessionNotes.childId} IN(SELECT id FROM ${children} WHERE parent_id = ${session.user.id})`);
    }
    // Admins see all

    const data = await db.query.sessionNotes.findMany({
        where: conditions.length > 0 ? and(...conditions) : undefined,
        orderBy: [desc(sessionNotes.date)],
        with: {
            child: true,
            therapy: true,
            therapist: true,
        }
    });

    return data.map((n: any) => ({
        ...n,
        date: convertUTCToIST(n.date),
        createdAt: convertUTCToIST(n.createdAt),
        updatedAt: convertUTCToIST(n.updatedAt),
        parentViewedAt: n.parentViewedAt ? convertUTCToIST(n.parentViewedAt) : null
    }));
}

export async function fetchSessionNote(id: string) {
    const session = await auth();
    if (!session?.user) return null;

    const note: any = await db.query.sessionNotes.findFirst({
        where: eq(sessionNotes.id, id),
        with: {
            child: true,
            therapy: true,
            therapist: true,
        }
    });

    if (!note) return null;

    // Role-based access control
    if (session.user.role === "THERAPIST" && note.therapistId !== session.user.id) {
        return null;
    }
    if (session.user.role === "PARENT") {
        const child: any = await db.query.children.findFirst({
            where: eq(children.id, note.childId),
        });
        if (!child || child.parentId !== session.user.id) return null;
    }

    // Track parent view
    if (session.user.role === "PARENT" && !note.parentViewedAt) {
        await db.update(sessionNotes)
            .set({ parentViewedAt: new Date() })
            .where(eq(sessionNotes.id, id));
        note.parentViewedAt = new Date();
    }

    return {
        ...note,
        date: convertUTCToIST(note.date),
        createdAt: convertUTCToIST(note.createdAt),
        updatedAt: convertUTCToIST(note.updatedAt),
        parentViewedAt: note.parentViewedAt ? convertUTCToIST(note.parentViewedAt) : null,
    };
}

export async function fetchHomePrograms(childId?: string) {
    const session = await auth();
    if (!session?.user) return [];

    const conditions = [];

    if (childId) {
        conditions.push(eq(homePrograms.childId, childId));
    }

    if (session.user.role === "PARENT") {
        conditions.push(sql`${homePrograms.childId} IN(SELECT id FROM ${children} WHERE parent_id = ${session.user.id})`);
    } else if (session.user.role === "THERAPIST" && !childId) {
        conditions.push(eq(homePrograms.therapistId, session.user.id));
    }

    const data = await db.query.homePrograms.findMany({
        where: conditions.length > 0 ? and(...conditions) : undefined,
        orderBy: [desc(homePrograms.createdAt)],
        with: {
            child: true,
            therapy: true,
            therapist: true,
            tasks: true,
        }
    });

    return data.map((p: any) => ({
        ...p,
        createdAt: convertUTCToIST(p.createdAt),
        updatedAt: convertUTCToIST(p.updatedAt)
    }));
}

// Group home programs by therapy (role-scoped) for the therapy card view
export async function fetchHomeProgramTherapyGroups() {
    const session = await auth();
    if (!session?.user) return [];

    const conditions = [];

    if (session.user.role === "PARENT") {
        conditions.push(sql`${homePrograms.childId} IN (SELECT id FROM ${children} WHERE parent_id = ${session.user.id})`);
    } else if (session.user.role === "THERAPIST") {
        conditions.push(eq(homePrograms.therapistId, session.user.id));
    }

    const rows = await db
        .select({
            therapyId: homePrograms.therapyId,
            therapyName: therapies.name,
            total: sql<number>`count(*)::int`,
            activeCount: sql<number>`count(*) FILTER (WHERE ${homePrograms.status} = 'ACTIVE')::int`,
        })
        .from(homePrograms)
        .innerJoin(therapies, eq(therapies.id, homePrograms.therapyId))
        .where(conditions.length > 0 ? and(...conditions) : undefined)
        .groupBy(homePrograms.therapyId, therapies.name)
        .orderBy(asc(therapies.name));

    return rows;
}

// Assigned/visible children (role-scoped) with home-program counts, for the therapist child card view
export async function fetchHomeProgramChildGroups() {
    const session = await auth();
    if (!session?.user) return [];

    const childConditions = [eq(children.status, "ACTIVE")];

    if (session.user.role === "PARENT") {
        childConditions.push(eq(children.parentId, session.user.id));
    } else if (session.user.role === "THERAPIST") {
        childConditions.push(
            sql`EXISTS(
                SELECT 1 FROM "child_therapies"
                WHERE "child_therapies"."child_id" = ${children.id}
                AND "child_therapies"."therapist_id" = ${session.user.id}
            )`
        );
    }

    // When a therapist views, only count the programs they own.
    const joinCondition = session.user.role === "THERAPIST"
        ? and(eq(homePrograms.childId, children.id), eq(homePrograms.therapistId, session.user.id))
        : eq(homePrograms.childId, children.id);

    const rows = await db
        .select({
            childId: children.id,
            childName: children.name,
            total: sql<number>`count(${homePrograms.id})::int`,
            activeCount: sql<number>`count(${homePrograms.id}) FILTER (WHERE ${homePrograms.status} = 'ACTIVE')::int`,
        })
        .from(children)
        .leftJoin(homePrograms, joinCondition)
        .where(and(...childConditions))
        .groupBy(children.id, children.name)
        .orderBy(asc(children.name));

    return rows;
}

export async function fetchHomeProgramsPaginated(page: number, limit: number, search = "", status = "ALL", therapyId = "", childId = "") {
    const session = await auth();
    if (!session?.user) return { data: [], meta: { total: 0, page: 1, limit: 10, totalPages: 0 } };

    const offset = (page - 1) * limit;
    const conditions = [];

    if (status && status !== "ALL") {
        conditions.push(eq(homePrograms.status, status as any));
    }

    if (therapyId) {
        conditions.push(eq(homePrograms.therapyId, therapyId));
    }

    if (childId) {
        conditions.push(eq(homePrograms.childId, childId));
    }

    if (session.user.role === "PARENT") {
        conditions.push(sql`${homePrograms.childId} IN(SELECT id FROM ${children} WHERE parent_id = ${session.user.id})`);
    } else if (session.user.role === "THERAPIST") {
        conditions.push(eq(homePrograms.therapistId, session.user.id));
    }

    if (search) {
        conditions.push(
            or(
                ilike(homePrograms.title, `% ${search}% `),
                sql`EXISTS(
    SELECT 1 FROM "children" 
                    WHERE "children"."id" = ${homePrograms.childId} 
                    AND "children"."name" ILIKE ${`%${search}%`}
)`
            )
        );
    }

    const [data, totalResult] = await Promise.all([
        db.query.homePrograms.findMany({
            where: conditions.length > 0 ? and(...conditions) : undefined,
            limit,
            offset,
            orderBy: [desc(homePrograms.createdAt)],
            with: {
                child: true,
                therapy: true,
                therapist: true,
                tasks: true,
                submissions: {
                    orderBy: (submissions, { desc }) => [desc(submissions.date)],
                    with: {
                        submissionTasks: true,
                    },
                },
            }
        }),
        db.select({ count: count() }).from(homePrograms).where(conditions.length > 0 ? and(...conditions) : undefined)
    ]);

    const total = totalResult[0].count;

    return {
        data: data.map((p: any) => ({
            ...p,
            createdAt: convertUTCToIST(p.createdAt),
            updatedAt: convertUTCToIST(p.updatedAt),
            submissions: p.submissions?.map((s: any) => ({
                ...s,
                date: convertUTCToIST(s.date)
            })) || []
        })),
        meta: {
            total,
            page,
            limit,
            totalPages: Math.ceil(total / limit)
        }
    };
}

export async function fetchHomeProgramDetails(id: string) {
    const session = await auth();
    if (!session?.user) return null;

    const program = await db.query.homePrograms.findFirst({
        where: eq(homePrograms.id, id),
        with: {
            child: true,
            therapy: true,
            therapist: true,
            tasks: true,
            submissions: {
                orderBy: (submissions, { desc }) => [desc(submissions.date)],
                with: {
                    submissionTasks: true,
                },
            },
        }
    });

    if (!program) return null;

    // Access check: ADMIN can see all, THERAPIST can see their own, PARENT can see their children's
    if (session.user.role === "PARENT") {
        const child = await db.query.children.findFirst({
            where: and(eq(children.id, program.childId), eq(children.parentId, session.user.id))
        });
        if (!child) return null;
    } else if (session.user.role === "THERAPIST") {
        if (program.therapistId !== session.user.id) return null;
    }

    return {
        ...program,
        createdAt: convertUTCToIST(program.createdAt),
        updatedAt: convertUTCToIST(program.updatedAt),
        submissions: program.submissions?.map((s: any) => ({
            ...s,
            date: convertUTCToIST(s.date)
        })) || []
    } as any;
}

export async function fetchHomeProgram(id: string) {
    const session = await auth();
    if (!session?.user) return null;

    const program = await db.query.homePrograms.findFirst({
        where: eq(homePrograms.id, id),
        with: {
            child: true,
            therapy: true,
            therapist: true,
            tasks: {
                orderBy: [asc(homeProgramTasks.createdAt)],
            },
        }
    });

    if (!program) return null;

    // Access check: ADMIN can see all, THERAPIST only their own, PARENT cannot edit
    if (session.user.role === "PARENT") return null;
    if (session.user.role === "THERAPIST" && program.therapistId !== session.user.id) return null;

    return program;
}

export async function fetchChildFeeDetails(
    childId: string,
    filters?: {
        startDate?: Date;
        endDate?: Date;
        therapyId?: string;
    }
) {
    const session = await auth();
    if (!session?.user) return null;

    // 1. Fetch Child Details
    const child = await db.query.children.findFirst({
        where: eq(children.id, childId),
        with: {
            parent: true,
            therapyTypes: {
                with: { // Need feePerSession
                    therapy: true
                }
            }
        }
    });

    if (!child) return null;

    // Access Control
    if (session.user.role === "PARENT" && child.parentId !== session.user.id) return null;
    if (session.user.role === "THERAPIST") {
        const isAssigned = await db.query.childTherapies.findFirst({
            where: and(
                eq(childTherapies.childId, childId),
                eq(childTherapies.therapistId, session.user.id)
            )
        });
        if (!isAssigned) return null;
    }

    // Prepare Session Filters
    const conditions = [eq(sessions.childId, childId)];

    if (filters?.startDate) {
        conditions.push(gte(sessions.date, filters.startDate));
    }
    if (filters?.endDate) {
        // Set end date to end of day to include all sessions on that day
        const endOfDay = new Date(filters.endDate);
        endOfDay.setHours(23, 59, 59, 999);
        conditions.push(lte(sessions.date, endOfDay));
    }
    if (filters?.therapyId && filters.therapyId !== "ALL") {
        conditions.push(eq(sessions.therapyId, filters.therapyId));
    }

    // Fetch all sessions
    const childSessions = await db.query.sessions.findMany({
        where: and(...conditions),
        orderBy: [desc(sessions.date)],
        with: {
            therapy: true,
            therapist: true,
        }
    });

    // Fetch all payments for the period
    const paymentConditions = [eq(payments.childId, childId)];
    if (filters?.startDate) {
        paymentConditions.push(gte(payments.date, formatDateToLocal(filters.startDate)));
    }
    if (filters?.endDate) {
        paymentConditions.push(lte(payments.date, formatDateToLocal(filters.endDate)));
    }

    const childPayments = await db.query.payments.findMany({
        where: and(...paymentConditions),
        orderBy: [desc(payments.date)]
    });

    const detailedSessions = await Promise.all(childSessions.map(async (s) => {
        // Determine Fee
        // 1. Check if there is a specific fee for this child + therapy combo
        // Note: The schema has childTherapies with feePerSession.
        // We need to look up childTherapies for (childId, therapyId).
        // Since we didn't fetch it in the main query efficiently, let's do it or map it.
        // Optimization: Fetch all childTherapies for this child once.

        return {
            ...s,
            date: convertUTCToIST(s.date),
        };
    }));

    // Re-fetching child therapies map for fee lookup
    const strategies = await db.query.childTherapies.findMany({
        where: eq(childTherapies.childId, childId)
    });

    const feeMap = new Map<string, string>(); // therapyId -> fee
    strategies.forEach(st => {
        if (st.feePerSession) {
            feeMap.set(st.therapyId, st.feePerSession);
        }
    });

    let totalFee = 0;
    let totalAssignedFee = 0;
    let presentCount = 0;
    let absentCount = 0;
    let excusedCount = 0;
    const therapyFees: Record<string, number> = {};
    const assignedTherapyBreakdown: Record<string, number> = {};

    // For MONTH payment-type therapies, the flat fee is charged once per calendar
    // month rather than once per session. These sets track which (therapy, month)
    // combos have already been billed / earned so we don't double count.
    const monthlyAssignedCounted = new Set<string>();
    const monthlyPresentCounted = new Set<string>();

    const sessionData = detailedSessions.map(s => {
        let fee = 0;
        // Logic: Fee applicable only if PRESENT?
        // User requirements: "need attendance fees details"
        // Usually, Absent implies no fee, but sometimes late cancellation charge exists.
        // For this task, I'll assume Fee is charged only for PRESENT.

        let feePerSession = s.therapy.chargePerSession ? Number(s.therapy.chargePerSession) : 0;

        // Override with custom fee if exists
        if (feeMap.has(s.therapyId)) {
            feePerSession = Number(feeMap.get(s.therapyId));
        }

        const shortName = s.therapy.name
            .split(" ")
            .map(word => word[0])
            .join("")
            .toUpperCase();
        therapyFees[shortName] = feePerSession;

        const isMonthly = s.therapy.paymentType === "MONTH";
        const monthDedupKey = `${s.therapyId}|${s.date.getFullYear()}-${s.date.getMonth()}`;

        // A rescheduled session (created to replace a missed one) is not billed —
        // the original session is billed instead.
        if (s.rescheduleFrom) {
            if (s.attendance === "PRESENT") presentCount++;
            else if (s.attendance === "ABSENT") absentCount++;
            else if (s.attendance === "EXCUSED") excusedCount++;
            return { ...s, fee: 0 };
        }

        assignedTherapyBreakdown[shortName] = (assignedTherapyBreakdown[shortName] || 0) + 1;

        // All assigned sessions count towards Total Assigned Fee
        if (isMonthly) {
            if (!monthlyAssignedCounted.has(monthDedupKey)) {
                monthlyAssignedCounted.add(monthDedupKey);
                totalAssignedFee += feePerSession;
            }
        } else {
            totalAssignedFee += feePerSession;
        }

        if (s.attendance === "PRESENT") {
            presentCount++;
            if (isMonthly) {
                if (!monthlyPresentCounted.has(monthDedupKey)) {
                    monthlyPresentCounted.add(monthDedupKey);
                    fee = feePerSession;
                    totalFee += fee;
                }
            } else {
                fee = feePerSession;
                totalFee += fee;
            }
        } else if (s.attendance === "ABSENT") {
            absentCount++;
        } else if (s.attendance === "EXCUSED") {
            excusedCount++;
        }

        return {
            ...s,
            fee
        };
    });

    let paidAmount = 0;
    childPayments.forEach(p => {
        paidAmount += Number(p.amount);
    });

    // Previous-month absent credit (see lib/absent-credit.ts)
    const credit = filters?.startDate && filters?.endDate
        ? (await getAbsentCredits(
            [childId],
            filters.startDate.toISOString().slice(0, 10),
            filters.endDate.toISOString().slice(0, 10),
            filters.therapyId,
        )).get(childId)
        : undefined;
    const absentCredit = credit?.total ?? 0;

    // Unpaid dues (or advance) carried from months before the period — lib/previous-dues.ts.
    // Payments aren't tied to a therapy, so this only applies to the all-therapies view.
    const previousDues: PreviousDues = filters?.startDate && (!filters.therapyId || filters.therapyId === "ALL")
        ? (await getPreviousDues([childId], filters.startDate)).get(childId) ?? EMPTY_PREVIOUS_DUES
        : EMPTY_PREVIOUS_DUES;
    const periodBill = totalAssignedFee - absentCredit;
    // Everything up to the end date (same totals whatever the start date).
    const netBill = periodBill + previousDues.billed;
    const totalPaid = paidAmount + previousDues.paid;

    return {
        child,
        summary: {
            totalSessions: detailedSessions.length,
            present: presentCount,
            absent: absentCount,
            excused: excusedCount,
            totalFee, // Attended Fee
            totalAssignedFee, // Total Bill Fee (before absent credit)
            absentCredit,
            absentCreditLines: credit?.lines ?? [],
            /** This period's bill after the absent credit. */
            periodBill,
            previousDues,
            /** Total Bill = this period's bill + everything billed before it. */
            netBill,
            /** Paid = payments in the period + everything paid before it. */
            paidFee: totalPaid,
            /** Payments made within the period (the payment list below). */
            periodPaid: paidAmount,
            pendingFees: netBill - totalPaid,
            therapyFees,
            assignedTherapyBreakdown
        },
        sessions: sessionData,
        payments: childPayments
    };
}

export async function fetchChildrenFeeSummary(startDate?: Date, endDate?: Date, therapyId?: string, childId?: string) {
    const session = await auth();
    if (!session?.user) return [];

    const start = startDate;
    let end = endDate;

    if (end) {
        end = new Date(end);
        end.setHours(23, 59, 59, 999);
    }

    // Access Control - Filter children based on user role
    const childConditions = [];
    childConditions.push(eq(children.status, "ACTIVE"));

    if (childId && childId !== "ALL") {
        childConditions.push(eq(children.id, childId));
    }

    if (session.user.role === "PARENT") {
        childConditions.push(eq(children.parentId, session.user.id));
    } else if (session.user.role === "THERAPIST") {
        childConditions.push(
            sql`EXISTS(
    SELECT 1 FROM "child_therapies" 
                WHERE "child_therapies"."child_id" = ${children.id} 
                AND "child_therapies"."therapist_id" = ${session.user.id}
)`
        );
    }

    // 1. Fetch All Sessions within the date range, filtered by role
    const sessionFilterConditions = [];
    if (start) sessionFilterConditions.push(gte(sessions.date, start));
    if (end) sessionFilterConditions.push(lte(sessions.date, end));
    if (therapyId && therapyId !== "ALL") {
        sessionFilterConditions.push(eq(sessions.therapyId, therapyId));
    }
    if (childId && childId !== "ALL") {
        sessionFilterConditions.push(eq(sessions.childId, childId));
    }

    if (session.user.role === "PARENT") {
        const parentChildren = await db.query.children.findMany({
            where: eq(children.parentId, session.user.id),
            columns: { id: true }
        });
        const kidIds = parentChildren.map(c => c.id);
        if (kidIds.length === 0) return [];
        sessionFilterConditions.push(or(...kidIds.map(id => eq(sessions.childId, id))));
    } else if (session.user.role === "THERAPIST") {
        const therapistChildren = await db.query.childTherapies.findMany({
            where: eq(childTherapies.therapistId, session.user.id),
            columns: { childId: true }
        });
        const kidIds = [...new Set(therapistChildren.map(ct => ct.childId))];
        if (kidIds.length === 0) return [];
        sessionFilterConditions.push(or(...kidIds.map(id => eq(sessions.childId, id))));
    }

    const childSessions = await db.query.sessions.findMany({
        where: and(...sessionFilterConditions),
        with: {
            child: {
                with: {
                    therapyTypes: true // to get custom fees
                }
            },
            therapy: true,
            therapist: true
        }
    });

    // 2. Fetch Payments for this period
    // Note: Payments are date-based. Should we track pending strictly by date range?
    // Usually pending is cumulative, but for "Fee Report" vs "Bill", let's show 
    // payments made in this period vs fees incurred in this period.
    // Or should we fetch ALL payments to show total pending?
    // User asked: "total sesstions from filtered date, total fee, paid fee, pending fee"
    // "Paid Fee" implies payments made within the range (or total paid ever?)
    // "Pending Fee" implies (Total Fee - Paid Fee).
    // Let's stick to the filtered date range for both fees incurred and payments made, 
    // BUT for Pending, it's tricky if they paid for last month in this month.
    // Let's assume Filter is for "What happened this month".

    // Actually, for "Pending Fee", it usually means current balance.
    // To accurately show pending fee, we'd need running balance from start of time.
    // For simplicity in this report: 
    // Total Fee = Sum of sessions in date range
    // Paid Fee = Sum of payments in date range
    // Pending Fee = Total Fee - Paid Fee (Net for this period)
    // If user wants Total Outstanding, that's a different query (all time).
    // Let's stick to "Period Report" for now.

    // Convert start/end to date strings for Payment query (date column type)
    const paymentFilterConditions = [];
    if (start) paymentFilterConditions.push(gte(payments.date, start.toISOString().split('T')[0]));
    if (end) paymentFilterConditions.push(lte(payments.date, end.toISOString().split('T')[0]));

    if (session.user.role === "PARENT") {
        const parentChildren = await db.query.children.findMany({
            where: eq(children.parentId, session.user.id),
            columns: { id: true }
        });
        const kidIds = parentChildren.map(c => c.id);
        if (kidIds.length === 0) return [];
        paymentFilterConditions.push(or(...kidIds.map(id => eq(payments.childId, id))));
    } else if (session.user.role === "THERAPIST") {
        // Therapists don't directly own payments, so this filter might not apply or needs adjustment
        // For now, let's assume therapists can see payments for children they are assigned to.
        const therapistChildren = await db.query.childTherapies.findMany({
            where: eq(childTherapies.therapistId, session.user.id),
            columns: { childId: true }
        });
        const kidIds = [...new Set(therapistChildren.map(ct => ct.childId))];
        if (kidIds.length === 0) return [];
        paymentFilterConditions.push(or(...kidIds.map(id => eq(payments.childId, id))));
    }

    const periodPayments = await db.query.payments.findMany({
        where: and(...paymentFilterConditions)
    });


    // 3. Aggregate Data by Child
    // Let's Refactor slightly: Fetch ALL active children to ensure we capture everyone
    // active children are needed for the report anyway
    const allChildren = await db.query.children.findMany({
        where: and(...childConditions), // Apply role-based conditions here
        with: {
            parent: true
        }
    });

    // Re-initialize map with all active children
    const fullSummaryMap = new Map<string, {
        childId: string;
        childName: string;
        caseNumber: string;
        parentName: string;
        therapistNames: Set<string>;
        present: number;
        absent: number;
        excused: number;
        totalFee: number;
        totalAssignedFee: number;
        paidFee: number;
        therapyBreakdown: Record<string, number>;
        assignedTherapyBreakdown: Record<string, number>;
        therapyFees: Record<string, number>;
        /** Amount actually billed per therapy (monthly therapies counted once per month). */
        therapyAmounts: Record<string, number>;
        /** Monthly therapies only: number of months billed. */
        therapyMonths: Record<string, number>;
    }>();

    allChildren.forEach(child => {
        fullSummaryMap.set(child.id, {
            childId: child.id,
            childName: child.name,
            caseNumber: child.caseNumber || "",
            parentName: child.parent?.name || "-",
            therapistNames: new Set(),
            present: 0,
            absent: 0,
            excused: 0,
            totalFee: 0,
            totalAssignedFee: 0,
            paidFee: 0,
            therapyBreakdown: {},
            assignedTherapyBreakdown: {},
            therapyFees: {},
            therapyAmounts: {},
            therapyMonths: {}
        });
    });

    // Fill Session Data
    // For MONTH payment-type therapies, the flat fee is charged once per calendar
    // month per child rather than once per session.
    const monthlyAssignedCounted = new Set<string>();
    const monthlyPresentCounted = new Set<string>();

    childSessions.forEach(session => {
        const entry = fullSummaryMap.get(session.childId);
        if (entry) {
            entry.therapistNames.add(session.therapist.name);

            // A rescheduled session (created to replace a missed one) is not billed —
            // the original session is billed instead. Attendance is still counted.
            if (session.rescheduleFrom) {
                if (session.attendance === "PRESENT") entry.present++;
                else if (session.attendance === "ABSENT") entry.absent++;
                else if (session.attendance === "EXCUSED") entry.excused++;
                return;
            }

            const customFeeObj = session.child.therapyTypes.find(ct => ct.therapyId === session.therapyId);
            const feePerSession = customFeeObj?.feePerSession ? Number(customFeeObj.feePerSession) : Number(session.therapy.chargePerSession || 0);

            const isMonthly = session.therapy.paymentType === "MONTH";
            const monthDedupKey = `${session.childId}|${session.therapyId}|${session.date.getFullYear()}-${session.date.getMonth()}`;

            // Therapy short name calculation
            const shortName = session.therapy.name
                .split(" ")
                .map(word => word[0])
                .join("")
                .toUpperCase();

            // Total Assigned Fee includes EVERY session in the period
            if (isMonthly) {
                if (!monthlyAssignedCounted.has(monthDedupKey)) {
                    monthlyAssignedCounted.add(monthDedupKey);
                    entry.totalAssignedFee += feePerSession;
                    entry.therapyAmounts[shortName] = (entry.therapyAmounts[shortName] || 0) + feePerSession;
                    entry.therapyMonths[shortName] = (entry.therapyMonths[shortName] || 0) + 1;
                }
            } else {
                entry.totalAssignedFee += feePerSession;
                entry.therapyAmounts[shortName] = (entry.therapyAmounts[shortName] || 0) + feePerSession;
            }

            // All assigned sessions breakdown
            entry.assignedTherapyBreakdown[shortName] = (entry.assignedTherapyBreakdown[shortName] || 0) + 1;
            entry.therapyFees[shortName] = feePerSession; // Store fee for this therapy

            if (session.attendance === "PRESENT") {
                entry.present++;
                if (isMonthly) {
                    if (!monthlyPresentCounted.has(monthDedupKey)) {
                        monthlyPresentCounted.add(monthDedupKey);
                        entry.totalFee += feePerSession;
                    }
                } else {
                    entry.totalFee += feePerSession;
                }

                // Update present breakdown (already calculated shortName above)
                const shortName = session.therapy.name
                    .split(" ")
                    .map(word => word[0])
                    .join("")
                    .toUpperCase();

                entry.therapyBreakdown[shortName] = (entry.therapyBreakdown[shortName] || 0) + 1;
            } else if (session.attendance === "ABSENT") {
                entry.absent++;
            } else if (session.attendance === "EXCUSED") {
                entry.excused++;
            }
        }
    });

    // Fill Payment Data
    periodPayments.forEach(payment => {
        const entry = fullSummaryMap.get(payment.childId);
        if (entry) {
            entry.paidFee += Number(payment.amount);
        }
    });

    // Previous-month absent credit (see lib/absent-credit.ts)
    const credits = startDate && endDate
        ? await getAbsentCredits(
            allChildren.map(c => c.id),
            startDate.toISOString().slice(0, 10),
            endDate.toISOString().slice(0, 10),
            therapyId,
        )
        : new Map<string, AbsentCredit>();

    // Unpaid dues (or advance) carried from months before the period — lib/previous-dues.ts.
    // Payments aren't tied to a therapy, so this only applies to the all-therapies view.
    const allTherapies = !therapyId || therapyId === "ALL";
    const previous = startDate && allTherapies
        ? await getPreviousDues(allChildren.map(c => c.id), startDate)
        : new Map<string, PreviousDues>();

    // Convert to array
    const report = Array.from(fullSummaryMap.values()).map(item => {
        const credit = credits.get(item.childId);
        const absentCredit = credit?.total ?? 0;
        const previousDues = previous.get(item.childId) ?? EMPTY_PREVIOUS_DUES;
        const periodBill = item.totalAssignedFee - absentCredit;
        return {
            ...item,
            therapistNames: Array.from(item.therapistNames).join(", "),
            absentCredit,
            absentCreditLines: credit?.lines ?? [],
            /** This period's bill after the previous-month absent credit. */
            periodBill,
            /** Payments made within the period. */
            periodPaid: item.paidFee,
            previousDues,
            // Everything up to the end date: months before the period are added in,
            // so any start date gives the same Total Bill / Paid / Pending.
            /** Total Bill = this period's bill + everything billed before it. */
            netBill: periodBill + previousDues.billed,
            /** Paid = payments in the period + everything paid before it. */
            paidFee: item.paidFee + previousDues.paid,
        };
    }).filter(item => {
        const hasSessions = item.totalAssignedFee > 0;
        const hasPayments = item.paidFee > 0;
        const hasCredit = item.absentCredit > 0;
        const hasPrevious = item.previousDues.months.length > 0;
        if (therapyId && therapyId !== "ALL") return hasSessions || hasCredit;
        return hasSessions || hasPayments || hasCredit || hasPrevious;
    });


    // Sort by Child Name Ascending
    return report.sort((a, b) => a.childName.localeCompare(b.childName));
}

export async function fetchGlobalSessionHistory(
    filters?: {
        startDate?: Date;
        endDate?: Date;
        therapyId?: string;
        therapistId?: string;
        childId?: string;
        status?: string;
        attendance?: string;
        page?: number;
        limit?: number;
    }
) {
    const session = await auth();
    if (!session?.user) return {
        sessions: [],
        pagination: { total: 0, pages: 0, current: 1 },
        summary: { totalFee: 0, totalPresent: 0 }
    };

    const page = filters?.page || 1;
    const limit = filters?.limit || 20;
    const offset = (page - 1) * limit;

    // Access Control
    // Parents can only see their own children
    if (session.user.role === "PARENT") {
        // If childId is provided, check if it belongs to parent
        if (filters?.childId) {
            const child = await db.query.children.findFirst({
                where: and(eq(children.id, filters.childId), eq(children.parentId, session.user.id))
            });
            if (!child) return {
                sessions: [],
                pagination: { total: 0, pages: 0, current: page },
                summary: { totalFee: 0, totalPresent: 0 }
            };
        }
        // Logic for PARENT fetching global history might be restricted effectively to their kids.
        // For now, let's assume this page is primarily for ADMIN/THERAPIST.
        // If PARENT accesses, we force filter by their children.
        // But the requirement implies "All Children", usually for Admin.
    }

    const conditions = [];

    if (filters?.startDate) {
        conditions.push(gte(sessions.date, filters.startDate));
    }
    if (filters?.endDate) {
        const endOfDay = new Date(filters.endDate);
        endOfDay.setHours(23, 59, 59, 999);
        conditions.push(lte(sessions.date, endOfDay));
    }
    if (filters?.therapyId && filters.therapyId !== "ALL") {
        conditions.push(eq(sessions.therapyId, filters.therapyId));
    }
    if (filters?.therapistId && filters.therapistId !== "ALL") {
        conditions.push(eq(sessions.therapistId, filters.therapistId));
    }
    if (filters?.childId && filters.childId !== "ALL") {
        conditions.push(eq(sessions.childId, filters.childId));
    }
    if (filters?.status && filters.status !== "ALL") {
        // Cast to any if strictly typed enum issues arise, or ensure filter values match enum
        conditions.push(eq(sessions.status, filters.status as any));
    }
    if (filters?.attendance && filters.attendance !== "ALL") {
        conditions.push(eq(sessions.attendance, filters.attendance as any));
    }

    // Role based additional filters
    if (session.user.role === "PARENT") {
        // Find all children IDs for this parent
        const parentChildren = await db.query.children.findMany({
            where: eq(children.parentId, session.user.id),
            columns: { id: true }
        });
        const kidIds = parentChildren.map(c => c.id);
        if (kidIds.length === 0) return {
            sessions: [],
            pagination: { total: 0, pages: 0, current: page },
            summary: { totalFee: 0, totalPresent: 0 }
        }; // No kids, no sessions

        // If specific child requested, check if in list
        if (filters?.childId && !kidIds.includes(filters.childId)) return {
            sessions: [],
            pagination: { total: 0, pages: 0, current: page },
            summary: { totalFee: 0, totalPresent: 0 }
        };

        if (!filters?.childId) {
            // Drizzle doesn't have `inArray` imported yet? Let's check imports.
            // If not, we iterate or use `or`. `inArray` is better.
            // Let's assume we can add `inArray` import or use `or`.
            // For now, let's stick to what we have. A parent usually has few kids.
            // conditions.push(inArray(sessions.childId, kidIds));
            // I'll add `inArray` to imports in next step if needed. 
            // For safety without `inArray`, I'll map `eq` with `or`.
            conditions.push(or(...kidIds.map(id => eq(sessions.childId, id))));
        }
    } else if (session.user.role === "THERAPIST") {
        // Therapists can generally see all sessions or just theirs? 
        // "Global Session History" typically implies Admin view. 
        // If Therapist views, maybe they can see all or just assigned.
        // Let's allow THERAPIST to see all for now, or filter by their assignment if requested.
        // Requirement said "Session History need all child seperate page".
    }

    // 1. Fetch All Matching Data (No Limit/Offset)
    // We fetch everything to ensure we can calculate accurate Total Fees and Counts for the filter.
    const history = await db.query.sessions.findMany({
        where: and(...conditions),
        orderBy: [desc(sessions.date)],
        with: {
            child: true,
            therapy: true,
            therapist: true
        }
    });

    // Calculate Fees (simple logic: feePerSession from therapy or override)
    // Let's fetch all fee overrides.
    const allOverrides = await db.query.childTherapies.findMany();
    const feeMap = new Map<string, number>(); // key: `${ childId } -${ therapyId } `
    allOverrides.forEach(o => {
        if (o.feePerSession) {
            feeMap.set(`${o.childId} -${o.therapyId} `, Number(o.feePerSession));
        }
    });

    let totalFee = 0;
    let totalPresent = 0;

    // For MONTH payment-type therapies, the flat fee is earned once per calendar
    // month (per child) that had a PRESENT session, rather than once per session.
    const monthlyPresentCounted = new Set<string>();

    const enrichedSessions = history.map(s => {
        let fee = 0;
        let feePerSession = s.therapy.chargePerSession ? Number(s.therapy.chargePerSession) : 0;
        const key = `${s.childId} -${s.therapyId} `;
        if (feeMap.has(key)) {
            feePerSession = feeMap.get(key)!;
        }

        if (s.attendance === "PRESENT") {
            totalPresent++;
            // Rescheduled sessions are not billed (the original session is).
            if (s.rescheduleFrom) {
                // no fee
            } else if (s.therapy.paymentType === "MONTH") {
                const sessionDate = new Date(s.date);
                const monthDedupKey = `${s.childId}|${s.therapyId}|${sessionDate.getFullYear()}-${sessionDate.getMonth()}`;
                if (!monthlyPresentCounted.has(monthDedupKey)) {
                    monthlyPresentCounted.add(monthDedupKey);
                    fee = feePerSession;
                    totalFee += fee;
                }
            } else {
                fee = feePerSession;
                totalFee += fee;
            }
        }

        return {
            ...s,
            fee
        };
    });

    const total = enrichedSessions.length;
    const totalPages = Math.ceil(total / limit);
    const start = (page - 1) * limit;
    const end = start + limit;
    const paginatedSessions = enrichedSessions.slice(start, end);

    return {
        sessions: paginatedSessions,
        pagination: {
            total,
            pages: totalPages,
            current: page
        },
        summary: {
            totalFee,
            totalPresent
        }
    };
}

export async function fetchDashboardStats() {
    const session = await auth();
    if (!session?.user || (session.user.role !== "ADMIN" && session.user.role !== "THERAPIST")) {
        return null;
    }

    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const tomorrow = new Date(today);
    tomorrow.setDate(tomorrow.getDate() + 1);

    const last7Days = new Date(today);
    last7Days.setDate(last7Days.getDate() - 6);

    const last30Days = new Date(today);
    last30Days.setDate(last30Days.getDate() - 29);

    // 1. Counts
    // Active Children
    const [activeChildren] = await db.select({ count: count() })
        .from(children)
        .where(eq(children.status, "ACTIVE"));

    // Active Therapists
    const [activeTherapists] = await db.select({ count: count() })
        .from(users)
        .where(and(or(eq(users.role, "THERAPIST"), eq(users.role, "ATTENDER")), eq(users.status, "ACTIVE")));

    // Today's Sessions
    const [todaySessions] = await db.select({ count: count() })
        .from(sessions)
        .where(and(gte(sessions.date, today), lte(sessions.date, tomorrow)));

    // 2. Weekly Trend (Last 7 Days)
    const rawTrend = await db.query.sessions.findMany({
        where: gte(sessions.date, last7Days),
        columns: { date: true }
    });

    const trendMap = new Map<string, number>();
    // Initialize last 7 days with 0
    for (let i = 0; i < 7; i++) {
        const d = new Date(last7Days);
        d.setDate(d.getDate() + i);
        const key = d.toLocaleDateString('en-IN', { weekday: 'short' }); // Mon, Tue...
        trendMap.set(key, 0);
    }

    const trendData: { name: string; sessions: number }[] = [];

    const days: { date: Date; label: string }[] = [];
    for (let i = 0; i < 7; i++) {
        const d = new Date(last7Days);
        d.setDate(d.getDate() + i);
        days.push({
            date: d,
            label: d.toLocaleDateString('en-US', { weekday: 'short' })
        });
    }

    const counts = new Array(7).fill(0);
    rawTrend.forEach(s => {
        const sDate = new Date(s.date);
        sDate.setHours(0, 0, 0, 0);

        const index = days.findIndex(d => {
            const dayDate = new Date(d.date);
            dayDate.setHours(0, 0, 0, 0);
            return dayDate.getTime() === sDate.getTime();
        });

        if (index !== -1) {
            counts[index]++;
        }
    });

    days.forEach((d, i) => {
        trendData.push({ name: d.label, sessions: counts[i] });
    });


    // 3. Attendance Distribution (Last 30 Days)
    const rawAttendance = await db.query.sessions.findMany({
        where: gte(sessions.date, last30Days),
        columns: { attendance: true, status: true }
    });

    let present = 0;
    let absent = 0;
    let excused = 0;
    let scheduled = 0;

    rawAttendance.forEach(s => {
        if (s.attendance === "PRESENT") present++;
        else if (s.attendance === "ABSENT") absent++;
        else if (s.attendance === "EXCUSED") excused++;
        else if (s.status === "SCHEDULED" || !s.attendance) scheduled++;
    });

    const attendanceData = [
        { name: "Present", value: present, color: "#22c55e" },
        { name: "Absent", value: absent, color: "#ef4444" },
        { name: "Excused", value: excused, color: "#eab308" },
    ];


    return {
        counts: {
            children: activeChildren.count,
            therapists: activeTherapists.count,
            todaySessions: todaySessions.count
        },
        charts: {
            trend: trendData,
            attendance: attendanceData.filter(d => d.value > 0)
        }
    };
}
export async function fetchCaseload() {
    const session = await auth();
    if (!session?.user || session.user.role !== "ADMIN") return [];

    // 1. Fetch All Active Therapists
    const therapists = await db.query.users.findMany({
        where: and(eq(users.role, "THERAPIST"), eq(users.status, "ACTIVE")),
        orderBy: [asc(users.name)]
    });

    // 2. For each therapist, find assigned children
    const caseload = await Promise.all(therapists.map(async (therapist) => {
        // Find assigned children via childTherapies
        const assigned = await db.query.childTherapies.findMany({
            where: eq(childTherapies.therapistId, therapist.id),
            with: {
                child: true
            }
        });

        // Deduplicate children (incase assigned to same kid for multiple therapies)
        const childMap = new Map();
        assigned.forEach(a => {
            if (a.child.status === "ACTIVE") {
                childMap.set(a.childId, a.child);
            }
        });

        return {
            therapist: {
                id: therapist.id,
                name: therapist.name,
                specialization: therapist.specialization
            },
            children: Array.from(childMap.values())
        };
    }));

    // Sort by caseload size desc? or name asc? Let's keep name asc (default map order)
    return caseload;
}

export async function fetchStaffAttendance(dateStr: string) {
    const session = await auth();
    if (!session?.user || session.user.role !== "ADMIN") return [];

    const records = await db.query.staffAttendance.findMany({
        where: eq(staffAttendance.date, dateStr),
        with: {
            user: true
        }
    });

    return records;
}

export async function fetchStaffMonthlyAttendance(startStr: string, endStr: string) {
    const session = await auth();
    if (!session?.user || session.user.role !== "ADMIN") return [];

    const records = await db.query.staffAttendance.findMany({
        where: and(gte(staffAttendance.date, startStr), lte(staffAttendance.date, endStr)),
        with: {
            user: true
        }
    });

    return records;
}

export async function fetchExpenses(startDate: Date, endDate: Date) {
    const session = await auth();
    if (!session?.user || session.user.role !== "ADMIN") return [];

    // Ensure we cover the full range
    const start = new Date(startDate);
    start.setHours(0, 0, 0, 0);

    const end = new Date(endDate);
    end.setHours(23, 59, 59, 999);

    // Note: expenses.date is "date" type in schema, which usually maps to string "YYYY-MM-DD"
    // Drizzle's gte/lte works best with strings for "date" columns, or Date objects for "timestamp".
    // Let's convert to strings to be safe for "date" column
    const startStr = start.toISOString().split('T')[0];
    const endStr = end.toISOString().split('T')[0];

    const data = await db.query.expenses.findMany({
        where: and(gte(expenses.date, startStr), lte(expenses.date, endStr)),
        orderBy: [desc(expenses.createdAt)]
    });

    return data;
}

export async function fetchChildMonthlyAttendance(startDate: Date, endDate: Date, therapyId?: string, therapistId?: string) {
    const session = await auth();
    if (!session?.user) return [];

    const conditions = [
        gte(sessions.date, startDate),
        lte(sessions.date, endDate)
    ];

    if (therapyId && therapyId !== "ALL") {
        conditions.push(eq(sessions.therapyId, therapyId));
    }

    if (therapistId && therapistId !== "ALL") {
        conditions.push(eq(sessions.therapistId, therapistId));
    }

    // Filter by role if needed - though usually ADMIN/THERAPIST needs this
    if (session.user.role === "PARENT") {
        return []; // Parents probably don't need the overview of all children
    }

    const data = await db.query.sessions.findMany({
        where: and(...conditions),
        with: {
            child: true,
        },
    });

    return data.map((s: any) => ({
        ...s,
        date: convertUTCToIST(s.date)
    }));
}

// --- Notification Data ---

export async function fetchRecipientOptions() {
    const session = await auth();
    if (!session?.user || session.user.role === "PARENT" || session.user.role === "ATTENDER") {
        return { parents: [] as any[], therapists: [] as any[] };
    }

    if (session.user.role === "ADMIN") {
        const [parents, therapists] = await Promise.all([
            db.query.users.findMany({
                where: and(eq(users.role, "PARENT"), eq(users.status, "ACTIVE")),
                orderBy: [asc(users.name)],
                with: { children: true },
            }),
            db.query.users.findMany({
                where: and(eq(users.role, "THERAPIST"), eq(users.status, "ACTIVE")),
                orderBy: [asc(users.name)],
            }),
        ]);
        return { parents, therapists };
    }

    // THERAPIST: only parents of children they are assigned to
    const assigned = await db.query.childTherapies.findMany({
        where: eq(childTherapies.therapistId, session.user.id),
        with: { child: { with: { parent: true } } },
    });

    const parentMap = new Map<string, any>();
    assigned.forEach(a => {
        const parent = a.child.parent;
        if (!parent || parent.status !== "ACTIVE") return;
        if (!parentMap.has(parent.id)) {
            parentMap.set(parent.id, { ...parent, children: [] });
        }
        parentMap.get(parent.id).children.push({ id: a.child.id, name: a.child.name });
    });

    return {
        parents: Array.from(parentMap.values()).sort((a, b) => a.name.localeCompare(b.name)),
        therapists: [] as any[],
    };
}

export async function fetchNotificationsPaginated(page: number, limit: number, view: "sent" | "received" = "received") {
    const session = await auth();
    if (!session?.user) return { data: [], meta: { total: 0, page: 1, limit, totalPages: 0 } };

    const offset = (page - 1) * limit;

    if (view === "received") {
        const [countResult] = await db.select({ value: count() })
            .from(notificationRecipients)
            .innerJoin(notifications, eq(notificationRecipients.notificationId, notifications.id))
            .where(eq(notificationRecipients.userId, session.user.id));
        const total = Number(countResult?.value || 0);

        const rows = await db.select({
            id: notifications.id,
            title: notifications.title,
            createdAt: notifications.createdAt,
            senderName: users.name,
            isRead: notificationRecipients.isRead,
        })
            .from(notificationRecipients)
            .innerJoin(notifications, eq(notificationRecipients.notificationId, notifications.id))
            .innerJoin(users, eq(notifications.senderId, users.id))
            .where(eq(notificationRecipients.userId, session.user.id))
            .orderBy(desc(notifications.createdAt))
            .limit(limit)
            .offset(offset);

        return {
            data: rows,
            meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
        };
    }

    // view === "sent": ADMIN sees all notifications, THERAPIST sees only their own
    const conditions = [];
    if (session.user.role === "THERAPIST") {
        conditions.push(eq(notifications.senderId, session.user.id));
    } else if (session.user.role !== "ADMIN") {
        return { data: [], meta: { total: 0, page: 1, limit, totalPages: 0 } };
    }

    const [countResult] = await db.select({ value: count() })
        .from(notifications)
        .where(conditions.length > 0 ? and(...conditions) : undefined);
    const total = Number(countResult?.value || 0);

    const rows = await db.query.notifications.findMany({
        where: conditions.length > 0 ? and(...conditions) : undefined,
        orderBy: [desc(notifications.createdAt)],
        limit,
        offset,
        with: {
            sender: true,
            recipients: true,
        },
    });

    return {
        data: rows.map(n => {
            const readCount = n.recipients.filter(r => r.isRead).length;
            return {
                id: n.id,
                title: n.title,
                createdAt: n.createdAt,
                senderName: n.sender?.name || "-",
                recipientCount: n.recipients.length,
                readCount,
                unreadCount: n.recipients.length - readCount,
            };
        }),
        meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
}

export async function fetchNotificationById(id: string) {
    const session = await auth();
    if (!session?.user) return null;

    const notification = await db.query.notifications.findFirst({
        where: eq(notifications.id, id),
        with: {
            sender: true,
            recipients: { with: { user: true } },
        },
    });

    if (!notification) return null;

    if (session.user.role === "PARENT") {
        const recipient = notification.recipients.find(r => r.userId === session.user.id);
        if (!recipient) return null;

        if (!recipient.isRead) {
            await db.update(notificationRecipients)
                .set({ isRead: true, readAt: new Date() })
                .where(eq(notificationRecipients.id, recipient.id));
        }
    } else if (session.user.role === "THERAPIST") {
        const recipient = notification.recipients.find(r => r.userId === session.user.id);
        const isSender = notification.senderId === session.user.id;
        if (!recipient && !isSender) return null;

        if (recipient && !recipient.isRead) {
            await db.update(notificationRecipients)
                .set({ isRead: true, readAt: new Date() })
                .where(eq(notificationRecipients.id, recipient.id));
        }
    }
    // ADMIN can view any notification

    return notification;
}

export async function fetchUnreadNotificationCount() {
    const session = await auth();
    if (!session?.user) return 0;

    const [result] = await db.select({ value: count() })
        .from(notificationRecipients)
        .where(and(
            eq(notificationRecipients.userId, session.user.id),
            eq(notificationRecipients.isRead, false)
        ));

    return Number(result?.value || 0);
}
