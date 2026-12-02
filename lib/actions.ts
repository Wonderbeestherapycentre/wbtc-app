"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import fs from "fs";
import path from "path";
import crypto from "crypto";

import { signIn, signOut } from "@/auth";
import { AuthError } from "next-auth";
import { db } from "./db";
import {
    getUserDeleteBlocker, getTherapyDeleteBlocker, getSessionsDeleteBlocker,
    getChildDeleteBlocker, getGoalDeleteBlocker, getHomeProgramDeleteBlocker,
} from "./delete-guards";
import { users, children, therapies, sessions, childTherapies, goals, sessionNotes, homePrograms, homeProgramTasks, homeProgramSubmissions, homeProgramSubmissionTasks, staffAttendance, expenses, payments, holidays, notifications, notificationRecipients, passwordResetTokens } from "./db/schema"; // Added reporting tables

import bcrypt from "bcryptjs";
import { eq, desc, asc, and, isNotNull, isNull, like, inArray, gte, lte, or, sql } from "drizzle-orm"; // Added inArray
import { addDays, isSameDay, setHours, setMinutes, getDay, startOfToday } from "date-fns";
import { auth } from "@/auth";
import { CreateUserSchema, UpdateUserSchema } from "./validations/user";
import { parseSpecializations, serializeSpecializations } from "./specialization";
import { CreateHolidaySchema } from "./validations/holiday";
import { ChildSchema } from "./validations/child";
import { GoalSchema, UpdateGoalSchema } from "./validations/goal";
import { SessionNoteSchema, UpdateSessionNoteSchema } from "./validations/session-note";
import { SessionSchema, UpdateSessionSchema, MonthlyScheduleSchema } from "./validations/session";
import { HomeProgramSchema, UpdateHomeProgramSchema } from "./validations/home-program";
import { NotificationSchema } from "./validations/notification";
import { generateSecurePassword } from "./utils/password";
import { validatePassword } from "./validations/password";
import { saveHomeProgramReport } from "./home-program-report";
import { ZodError } from "zod";

// Utility function to format Zod errors
function formatZodErrors(error: ZodError) {
    const fieldErrors: Record<string, string> = {};
    error.issues.forEach((issue) => {
        const path = issue.path.join(".");
        fieldErrors[path] = issue.message;
    });
    return fieldErrors;
}

export async function authenticate(
    prevState: string | undefined,
    formData: FormData,
) {
    try {
        const email = formData.get("email") as string || "";
        const password = formData.get("password") as string || "";

        await signIn("credentials", { email, password, redirectTo: "/dashboard" });
    } catch (error) {
        if (error instanceof AuthError) {
            switch (error.type) {
                case "CredentialsSignin":
                    return "Invalid credentials.";
                default:
                    return "Something went wrong.";
            }
        }
        throw error;
    }
}

export async function signOutAction() {
    await signOut({ redirectTo: "/" });
}

export async function register(prevState: string | undefined, formData: FormData) {
    const name = formData.get("name") as string;
    const email = formData.get("email") as string;
    const password = formData.get("password") as string;

    if (!email || !password || !name) return "Missing fields";

    const passwordError = validatePassword(password);
    if (passwordError) return passwordError;

    const existingUser = await db.query.users.findFirst({
        where: eq(users.email, email),
    });

    if (existingUser) return "User already exists";

    const hashedPassword = await bcrypt.hash(password, 10);

    // Default role: PARENT? Or ADMIN for first user? 
    // Logic: If no users exist, first is ADMIN. Otherwise PARENT.
    // For now, let's hardcode PARENT unless explicitly set elsewhere usually.
    // But for this "Revamp" maybe we assume Admin creates users?
    // If this is public registration, PARENT is safer.

    const userCount = await db.select().from(users).then(res => res.length);
    const role = userCount === 0 ? "ADMIN" : "PARENT";

    await db.insert(users).values({
        name,
        email,
        passwordHash: hashedPassword,
        role: role
    });

    return "Success";
}

export async function createUser(formData: FormData) {
    try {
        const session = await auth();
        console.log("createUser: Session User:", session?.user);

        if (session?.user?.role !== "ADMIN") {
            console.log("createUser: Unauthorized access attempt by", session?.user?.id);
            return { message: "Unauthorized: You must be an Admin" };
        }

        const rawName = formData.get("name") as string || "";
        const rawEmail = formData.get("email") as string || "";
        const rawPassword = formData.get("password") as string || "";
        const rawRole = formData.get("role") as string || "";
        const rawQualification = formData.get("qualification") as string || "";
        const rawSpecialization = serializeSpecializations(parseSpecializations(formData.get("specialization") as string)) ?? "";
        const rawMobile1 = formData.get("mobile1") as string || "";
        const rawMobile2 = formData.get("mobile2") as string || "";
        const rawAddress = formData.get("address") as string || "";
        const rawDoj = formData.get("doj") as string || "";
        const rawEndDate = formData.get("endDate") as string || "";
        const rawStatus = (formData.get("status") as string) || "ACTIVE";

        const validatedFields = CreateUserSchema.safeParse({
            name: rawName,
            email: rawEmail,
            password: rawPassword,
            role: rawRole,
            qualification: rawQualification,
            specialization: rawSpecialization,
            mobile1: rawMobile1,
            mobile2: rawMobile2,
            address: rawAddress,
            doj: rawDoj,
            endDate: rawEndDate,
            status: rawStatus
        });

        if (!validatedFields.success) {
            console.log("createUser: Validation failed", validatedFields.error.flatten().fieldErrors);
            return {
                message: "Validation Error",
                errors: validatedFields.error.flatten().fieldErrors
            };
        }

        const { name, email, role, qualification, specialization, mobile1, mobile2, address, doj, endDate, status } = validatedFields.data;
        let { password } = validatedFields.data;

        if (!password) {
            password = generateSecurePassword();
        }

        console.log("createUser: Validated Data:", { name, email, role, password: "[REDACTED]", qualification, specialization, mobile1, mobile2, address, doj, endDate });

        const existingUser = await db.query.users.findFirst({
            where: eq(users.email, email),
        });

        if (existingUser) return { message: "User already exists" };

        const hashedPassword = await bcrypt.hash(password, 10);

        await db.insert(users).values({
            name,
            email,
            passwordHash: hashedPassword,
            role,
            qualification,
            specialization,
            mobile1,
            mobile2,
            address,
            endDate,
            status,
        });

        // Handle Child Assignment
        if (role === "PARENT") {
            const childIdsStr = formData.get("childIds") as string;
            if (childIdsStr) {
                const childIds = JSON.parse(childIdsStr) as string[];
                const newUser = await db.query.users.findFirst({
                    where: eq(users.email, email),
                    columns: { id: true }
                });

                if (newUser && childIds.length > 0) {
                    // Assign selected children to this parent
                    for (const childId of childIds) {
                        await db.update(children)
                            .set({ parentId: newUser.id })
                            .where(eq(children.id, childId));
                    }
                }
            }
        }

        // Send credentials email
        try {
            const { sendCredentialsEmail } = await import('./email');
            const emailResult = await sendCredentialsEmail(email, name, email, password);

            if (!emailResult.success) {
                console.error('Failed to send credentials email:', emailResult.error);
            }
        } catch (emailError) {
            console.error('Error sending credentials email:', emailError);
            // Continue even if email fails - user is still created
        }

        revalidatePath("/settings");
        revalidatePath("/users");
        return { message: "User created and credentials sent via email" };
    } catch (error: any) {
        console.error("Create User Error:", error);
        return { message: error.message || "Failed to create user" };
    }
}



export async function deleteUser(userId: string) {
    const session = await auth();
    if (session?.user?.role !== "ADMIN") return { message: "Unauthorized" };

    if (userId === session.user.id) return { message: "Cannot delete yourself" };

    const blocker = await getUserDeleteBlocker(userId);
    if (blocker) return { message: blocker };

    try {
        await db.delete(users).where(eq(users.id, userId));
    } catch (error) {
        console.error("deleteUser error:", error);
        return { message: "Cannot delete this user. It still has records attached. Delete those first." };
    }
    revalidatePath("/settings");
    revalidatePath("/users");
    return { message: "User deleted" };
}


// --- Therapy Actions ---
export async function createTherapy(formData: FormData) {
    const session = await auth();
    if (session?.user?.role !== "ADMIN") return { message: "Unauthorized" };

    const name = formData.get("name") as string;
    const description = (formData.get("description") as string) || "";
    const price = (formData.get("price") as string) || "0";
    const paymentType = (formData.get("paymentType") as "SESSION" | "MONTH") || "SESSION";
    const status = (formData.get("status") as "ACTIVE" | "INACTIVE") || "ACTIVE";
    const duration = (formData.get("defaultDurationMinutes") as string) || "45";

    if (!name) return { message: "Name is required" };

    await db.insert(therapies).values({
        name,
        description,
        chargePerSession: price,
        paymentType,
        status,
        defaultDurationMinutes: parseInt(duration),
    });

    revalidatePath("/therapies");
    return { message: "Therapy service created" };
}

export async function updateTherapy(id: string, formData: FormData) {
    const session = await auth();
    if (session?.user?.role !== "ADMIN") return { message: "Unauthorized" };

    const name = formData.get("name") as string;
    const description = (formData.get("description") as string) || "";
    const price = (formData.get("price") as string) || "0";
    const paymentType = (formData.get("paymentType") as "SESSION" | "MONTH") || "SESSION";
    const status = (formData.get("status") as "ACTIVE" | "INACTIVE") || "ACTIVE";
    const duration = (formData.get("defaultDurationMinutes") as string) || "45";

    if (!name) return { message: "Name is required" };

    await db.update(therapies).set({
        name,
        description,
        chargePerSession: price,
        paymentType,
        status,
        defaultDurationMinutes: parseInt(duration),
    }).where(eq(therapies.id, id));

    revalidatePath("/therapies");
    return { message: "Therapy service updated" };
}

export async function deleteTherapy(id: string) {
    const session = await auth();
    if (session?.user?.role !== "ADMIN") return { message: "Unauthorized" };

    const blocker = await getTherapyDeleteBlocker(id);
    if (blocker) return { message: blocker };

    try {
        await db.delete(therapies).where(eq(therapies.id, id));
        revalidatePath("/therapies");
        return { message: "Therapy service deleted" };
    } catch (error) {
        console.error("deleteTherapy error:", error);
        return { message: "Cannot delete this therapy. It still has records attached. Delete those first." };
    }
}


// --- Session Actions ---
export async function createSession(formData: FormData) {
    const session = await auth();
    // Admin or Therapist can create sessions
    if (session?.user?.role === "PARENT") return { message: "Unauthorized" };

    try {
        // Parse FormData - now receiving date and time separately
        const dateStr = formData.get("date") as string;
        const timeStr = formData.get("time") as string;

        const [year, month, day] = dateStr.split('-').map(Number);
        const [hours, minutes] = timeStr.split(':').map(Number);

        // Construct a Date object that treats the IST values as UTC components.
        // This is "Wall Time" storage: 15:15 IST becomes 15:15 UTC in the object,
        // which .toISOString() then renders as 15:15:00.000Z.
        const dateObj = new Date(Date.UTC(year, month - 1, day, hours, minutes));

        // Validation: Check if date is a holiday
        const dateString = dateObj.toISOString().split('T')[0]; // YYYY-MM-DD
        const holiday = await db.query.holidays.findFirst({
            where: eq(holidays.date, dateString)
        });

        if (holiday) {
            return { message: `Cannot schedule: ${holiday.name} is on this date.` };
        }

        console.log('createSession Wall Time (Date.UTC):', {
            dateStr,
            timeStr,
            storedAs: dateObj.toISOString()
        });

        const data = {
            childId: formData.get("childId") as string,
            therapistId: formData.get("therapistId") as string,
            therapyId: formData.get("therapyId") as string,
            date: dateObj.toISOString(),
            durationMinutes: parseInt(formData.get("durationMinutes") as string || "45"),
            status: (formData.get("status") as "SCHEDULED" | "COMPLETED" | "CANCELLED" | "RESCHEDULED") || "SCHEDULED",
        };

        // Validate with Zod schema
        const validated = SessionSchema.parse(data);

        await db.insert(sessions).values({
            childId: validated.childId,
            therapistId: validated.therapistId,
            therapyId: validated.therapyId,
            date: dateObj, // Pass the Date object, not a string
            durationMinutes: validated.durationMinutes,
            status: validated.status,
        });

        revalidatePath("/schedule");
        return { message: "Session scheduled" };
    } catch (error) {
        if (error instanceof ZodError) {
            const fieldErrors = formatZodErrors(error);
            return { message: "Validation failed", errors: fieldErrors };
        }
        console.error("createSession error:", error);
        return { message: "Failed to create session" };
    }
}

type MonthlyPlanItem = {
    dateString: string; // yyyy-MM-dd
    sessionDate: Date;
    skipReason?: "PAST" | "HOLIDAY";
    holidayName?: string;
};

function parseMonthlyFormData(formData: FormData) {
    const selectedDaysStr = formData.get("selectedDays") as string;
    return {
        childId: formData.get("childId") as string,
        therapistId: formData.get("therapistId") as string,
        therapyId: formData.get("therapyId") as string,
        durationMinutes: parseInt(formData.get("durationMinutes") as string || "45"),
        startTime: formData.get("startTime") as string,
        startDate: formData.get("startDate") as string,
        endDate: formData.get("endDate") as string,
        selectedDays: selectedDaysStr ? JSON.parse(selectedDaysStr) : [],
    };
}

// Every selected weekday from start date to end date (inclusive), flagged if it will be skipped
async function buildMonthlyPlan(validated: { startTime: string; startDate: string; endDate: string; selectedDays: number[] }) {
    const [hours, minutes] = validated.startTime.split(':').map(Number);
    const [year, month, day] = validated.startDate.split('-').map(Number);
    const [endYear, endMonth, endDay] = validated.endDate.split('-').map(Number);
    const lastDate = new Date(endYear, endMonth - 1, endDay);
    const now = new Date();
    const plan: MonthlyPlanItem[] = [];

    for (
        let d = new Date(year, month - 1, day);
        d <= lastDate;
        d = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1)
    ) {
        if (!validated.selectedDays.includes(d.getDay())) continue;

        // Construct a Date object with UTC components matching the IST Wall Time
        const sessionDate = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate(), hours, minutes));
        const dateString = sessionDate.toISOString().split('T')[0];

        // Skip if the date is in the past (local date for accurate comparison)
        const localCompare = new Date(d.getFullYear(), d.getMonth(), d.getDate(), hours, minutes);
        if (localCompare < now) {
            plan.push({ dateString, sessionDate, skipReason: "PAST" });
            continue;
        }

        const holiday = await db.query.holidays.findFirst({
            where: eq(holidays.date, dateString)
        });
        if (holiday) {
            plan.push({ dateString, sessionDate, skipReason: "HOLIDAY", holidayName: holiday.name });
            continue;
        }

        plan.push({ dateString, sessionDate });
    }
    return plan;
}

export async function previewMonthlySchedule(formData: FormData) {
    const session = await auth();
    if (session?.user?.role !== "ADMIN") return { message: "Unauthorized", items: [] };

    try {
        const validated = MonthlyScheduleSchema.parse(parseMonthlyFormData(formData));
        const plan = await buildMonthlyPlan(validated);
        return {
            message: "ok",
            items: plan.map(p => ({ date: p.dateString, skipReason: p.skipReason, holidayName: p.holidayName })),
        };
    } catch (error) {
        if (error instanceof ZodError) {
            const fieldErrors = formatZodErrors(error);
            return { message: Object.values(fieldErrors)[0] || "Validation failed", items: [] };
        }
        console.error("previewMonthlySchedule error:", error);
        return { message: "Failed to build preview", items: [] };
    }
}

export async function createMonthlySchedule(formData: FormData) {
    const session = await auth();
    if (session?.user?.role !== "ADMIN") return { message: "Unauthorized" };

    try {
        // Parse FormData
        const selectedDaysStr = formData.get("selectedDays") as string;
        console.log('createMonthlySchedule raw input:', {
            childId: formData.get("childId"),
            therapistId: formData.get("therapistId"),
            therapyId: formData.get("therapyId"),
            startTime: formData.get("startTime"),
            startDate: formData.get("startDate"),
            endDate: formData.get("endDate"),
            selectedDaysStr
        });

        const data = parseMonthlyFormData(formData);

        // Validate with Zod schema
        const validated = MonthlyScheduleSchema.parse(data);
        console.log('createMonthlySchedule validated data:', validated);

        const plan = await buildMonthlyPlan(validated);
        const sessionsToInsert = plan
            .filter(p => !p.skipReason)
            .map(p => ({
                childId: validated.childId,
                therapistId: validated.therapistId,
                therapyId: validated.therapyId,
                date: p.sessionDate, // Pass Date object
                durationMinutes: validated.durationMinutes,
                status: "SCHEDULED" as const,
            }));

        if (sessionsToInsert.length > 0) {
            console.log(`Inserting ${sessionsToInsert.length} sessions...`);
            await db.insert(sessions).values(sessionsToInsert);
        } else {
            console.warn('No sessions were prepared for insertion (all might be in the past)');
            return { message: "No sessions were created (check if selected dates are in the past)" };
        }

        revalidatePath("/schedule");
        return { message: `${sessionsToInsert.length} sessions scheduled successfully` };
    } catch (error: any) {
        console.error("createMonthlySchedule error details:", {
            message: error.message,
            stack: error.stack,
            error
        });
        if (error instanceof ZodError) {
            const fieldErrors = formatZodErrors(error);
            return { message: "Validation failed", errors: fieldErrors };
        }
        return { message: `Failed to create monthly schedule: ${error.message || 'Unknown error'}` };
    }
}

export async function updateSession(id: string, formData: FormData) {
    const session = await auth();
    if (session?.user?.role === "PARENT") return { message: "Unauthorized" };

    try {
        // Completed sessions are final and cannot be edited.
        const existing = await db.query.sessions.findFirst({
            where: eq(sessions.id, id),
            columns: { status: true, date: true, attendance: true, rescheduleTo: true },
        });
        if (!existing) return { message: "Session not found" };
        if (existing.status === "COMPLETED") return { message: "Cannot edit a completed session." };
        if (existing.rescheduleTo) return { message: "This session was rescheduled. Edit the new session instead." };

        // Parse FormData - now receiving date and time separately
        const dateStr = formData.get("date") as string;
        const timeStr = formData.get("time") as string;

        const [year, month, day] = dateStr ? dateStr.split('-').map(Number) : [0, 0, 0];
        const [hours, minutes] = timeStr ? timeStr.split(':').map(Number) : [0, 0];

        const dateObj = dateStr && timeStr ? new Date(Date.UTC(year, month - 1, day, hours, minutes)) : undefined;

        if (dateObj) {
            // Validation: Check if date is a holiday
            const dateString = dateObj.toISOString().split('T')[0]; // YYYY-MM-DD
            const holiday = await db.query.holidays.findFirst({
                where: eq(holidays.date, dateString)
            });

            if (holiday) {
                return { message: `Cannot reschedule: ${holiday.name} is on this date.` };
            }

            console.log('updateSession Wall Time (Date.UTC):', {
                dateStr,
                timeStr,
                storedAs: dateObj.toISOString()
            });
        }

        const data = {
            id,
            childId: formData.get("childId") as string,
            therapistId: formData.get("therapistId") as string,
            therapyId: formData.get("therapyId") as string,
            date: dateObj?.toISOString(),
            durationMinutes: parseInt(formData.get("durationMinutes") as string || "45"),
            status: (formData.get("status") as "SCHEDULED" | "COMPLETED" | "CANCELLED" | "RESCHEDULED") || "SCHEDULED",
        };

        // Validate with Zod schema
        const validated = UpdateSessionSchema.parse(data);

        const updateData: any = {};
        if (validated.childId) updateData.childId = validated.childId;
        if (validated.therapistId) updateData.therapistId = validated.therapistId;
        if (validated.therapyId) updateData.therapyId = validated.therapyId;
        if (validated.date) updateData.date = dateObj; // Pass Date object
        if (validated.durationMinutes) updateData.durationMinutes = validated.durationMinutes;
        if (validated.status) updateData.status = validated.status;

        const isRescheduled = !!dateObj && dateObj.getTime() !== new Date(existing.date).getTime();

        if (isRescheduled && existing.rescheduleTo) {
            return { message: "This session was already rescheduled. Edit the new session instead." };
        }

        // Reschedule of a missed session (Absent / Excused): keep the original on its date as a
        // record and create a new linked session on the new date. The original stays billed;
        // the new one (rescheduleFrom set) is not billed.
        if (isRescheduled && (existing.attendance === "ABSENT" || existing.attendance === "EXCUSED")) {
            const newId = crypto.randomUUID();
            await db.batch([
                db.insert(sessions).values({
                    id: newId,
                    childId: updateData.childId,
                    therapistId: updateData.therapistId,
                    therapyId: updateData.therapyId,
                    date: dateObj!,
                    durationMinutes: updateData.durationMinutes,
                    status: "RESCHEDULED",
                    rescheduleFrom: id,
                }),
                db.update(sessions).set({ rescheduleTo: newId }).where(eq(sessions.id, id)),
            ]);
            revalidatePath("/schedule");
            revalidatePath("/attendance");
            revalidatePath("/fees");
            return { message: "Session rescheduled and updated" };
        }

        // Not yet attended: just move it. Status becomes RESCHEDULED and any attendance
        // marked for the old slot no longer applies, so it is cleared.
        if (isRescheduled) {
            updateData.status = "RESCHEDULED";
            if (existing.attendance) updateData.attendance = null;
        }

        await db.update(sessions).set(updateData).where(eq(sessions.id, id));

        revalidatePath("/schedule");
        revalidatePath("/attendance");
        return { message: isRescheduled ? "Session rescheduled and updated" : "Session updated" };
    } catch (error) {
        if (error instanceof ZodError) {
            const fieldErrors = formatZodErrors(error);
            return { message: "Validation failed", errors: fieldErrors };
        }
        console.error("updateSession error:", error);
        return { message: "Failed to update session" };
    }
}

export async function deleteSession(id: string) {
    const session = await auth();
    if (session?.user?.role !== "ADMIN") return { message: "Unauthorized" };

    const blocker = await getSessionsDeleteBlocker([id]);
    if (blocker) return { message: blocker };

    await db.delete(sessions).where(eq(sessions.id, id));
    revalidatePath("/schedule");
    return { message: "Session deleted" };
}

export async function deleteSessions(ids: string[]) {
    const session = await auth();
    if (session?.user?.role !== "ADMIN") return { message: "Unauthorized" };

    const validIds = (ids || []).filter(Boolean);
    if (validIds.length === 0) return { message: "No sessions selected" };

    const blocker = await getSessionsDeleteBlocker(validIds);
    if (blocker) return { message: blocker };

    await db.delete(sessions).where(inArray(sessions.id, validIds));
    revalidatePath("/schedule");
    return { message: `${validIds.length} session${validIds.length > 1 ? "s" : ""} deleted` };
}

export async function updateAttendance(sessionId: string, status: "PRESENT" | "ABSENT" | "EXCUSED") {
    const session = await auth();
    if (!session?.user || (session.user.role !== "ADMIN" && session.user.role !== "THERAPIST")) {
        return { message: "Unauthorized" };
    }

    try {
        const existing = await db.query.sessions.findFirst({
            where: eq(sessions.id, sessionId),
            columns: { status: true },
        });
        if (!existing) return { message: "Session not found" };

        const updateData: any = { attendance: status };

        // PRESENT completes the session. Switching away from PRESENT (Absent/Excused)
        // un-completes it again, otherwise it stays locked (no edit/delete) as COMPLETED.
        if (status === "PRESENT") {
            updateData.status = "COMPLETED";
        } else if (existing.status === "COMPLETED") {
            updateData.status = "SCHEDULED";
        }

        await db.update(sessions)
            .set(updateData)
            .where(eq(sessions.id, sessionId));

        revalidatePath("/attendance");
        revalidatePath("/schedule");
        return { message: "Attendance updated" };
    } catch (error) {
        console.error("updateAttendance error:", error);
        return { message: "Failed to update attendance" };
    }
}

export async function updateUser(userId: string, formData: FormData) {
    try {
        const session = await auth();
        if (session?.user?.role !== "ADMIN" && session?.user?.id !== userId) {
            return { message: "Unauthorized" };
        }

        const rawName = formData.get("name") as string || "";
        const rawEmail = formData.get("email") as string || "";
        const rawPassword = formData.get("password") as string || "";
        const rawRole = formData.get("role") as string || "";
        const rawQualification = formData.get("qualification") as string || "";
        const rawSpecialization = serializeSpecializations(parseSpecializations(formData.get("specialization") as string)) ?? "";
        const rawMobile1 = formData.get("mobile1") as string || "";
        const rawMobile2 = formData.get("mobile2") as string || "";
        const rawAddress = formData.get("address") as string || "";
        const rawDoj = formData.get("doj") as string || "";
        const rawEndDate = formData.get("endDate") as string || "";
        const rawStatus = (formData.get("status") as string) || "ACTIVE";

        const validatedFields = UpdateUserSchema.safeParse({
            name: rawName,
            email: rawEmail,
            role: rawRole,
            qualification: rawQualification,
            specialization: rawSpecialization,
            mobile1: rawMobile1,
            mobile2: rawMobile2,
            address: rawAddress,
            doj: rawDoj,
            endDate: rawEndDate,
            password: rawPassword,
            status: rawStatus
        });

        if (!validatedFields.success) {
            console.log("updateUser: Validation failed", validatedFields.error.flatten().fieldErrors);
            return {
                message: "Validation Error",
                errors: validatedFields.error.flatten().fieldErrors
            };
        }

        const { name, email, role, qualification, specialization, mobile1, mobile2, address, doj, endDate, password, status } = validatedFields.data;

        const updateData: any = { name, email, qualification, specialization, mobile1, mobile2, address, doj, endDate, status }; if (session.user.role === "ADMIN") {
            if (role) updateData.role = role;
            if (password && password.trim() !== "") {
                updateData.passwordHash = await bcrypt.hash(password, 10);
            }
        }

        await db.update(users)
            .set(updateData)
            .where(eq(users.id, userId));

        // Handle Child Assignment
        if (role === "PARENT" || session.user.role === "ADMIN") { // Admin can update parent's children
            // Check if we are updating a parent
            const updatedUserRole = role || (await db.query.users.findFirst({ where: eq(users.id, userId), columns: { role: true } }))?.role;

            if (updatedUserRole === "PARENT") {
                const childIdsStr = formData.get("childIds") as string;
                if (childIdsStr) {
                    const childIds = JSON.parse(childIdsStr) as string[];

                    // 1. Unassign children that were previously assigned but not in the new list
                    // Actually, simpler approach: 
                    // Set parentId=null for ALL children currently assigned to this parent
                    await db.update(children)
                        .set({ parentId: null })
                        .where(eq(children.parentId, userId));

                    // 2. Assign new list
                    if (childIds.length > 0) {
                        for (const childId of childIds) {
                            await db.update(children)
                                .set({ parentId: userId })
                                .where(eq(children.id, childId));
                        }
                    }
                }
            }
        }

        revalidatePath("/settings");
        revalidatePath("/users");
        return { message: "User updated" };
    } catch (error: any) {
        console.error("Update User Error:", error);
        return { message: error.message || "Failed to update user" };
    }
}


// --- Expense Actions --- (Update/Delete)


export async function updatePassword(prevState: any, formData: FormData) {
    const session = await auth();
    if (!session?.user?.id) return "Unauthorized";

    const currentPassword = formData.get("currentPassword") as string;
    const newPassword = formData.get("newPassword") as string;
    const confirmPassword = formData.get("confirmPassword") as string;

    if (!currentPassword || !newPassword || !confirmPassword) {
        return "All fields are required";
    }

    if (newPassword !== confirmPassword) {
        return "New passwords do not match";
    }

    const passwordError = validatePassword(newPassword);
    if (passwordError) return passwordError;

    const user = await db.query.users.findFirst({
        where: eq(users.id, session.user.id),
    });

    if (!user) return "User not found";

    const isMatch = await bcrypt.compare(currentPassword, user.passwordHash);
    if (!isMatch) {
        return "Incorrect current password";
    }

    const hashedPassword = await bcrypt.hash(newPassword, 10);

    await db.update(users)
        .set({ passwordHash: hashedPassword })
        .where(eq(users.id, session.user.id));

    return "Success";
}

// Admin-only: set a new password for a THERAPIST or PARENT (no current password required)
export async function adminResetPassword(userId: string, newPassword: string, confirmPassword: string) {
    const session = await auth();
    if (session?.user?.role !== "ADMIN") return { success: false, message: "Unauthorized" };

    if (!userId || !newPassword || !confirmPassword) {
        return { success: false, message: "All fields are required" };
    }
    if (newPassword !== confirmPassword) {
        return { success: false, message: "Passwords do not match" };
    }
    const passwordError = validatePassword(newPassword);
    if (passwordError) return { success: false, message: passwordError };

    const target = await db.query.users.findFirst({ where: eq(users.id, userId) });
    if (!target) return { success: false, message: "User not found" };
    if (target.role !== "THERAPIST" && target.role !== "PARENT") {
        return { success: false, message: "Password can only be changed for therapists and parents" };
    }

    const hashedPassword = await bcrypt.hash(newPassword, 10);
    await db.update(users)
        .set({ passwordHash: hashedPassword })
        .where(eq(users.id, userId));

    return { success: true, message: `Password updated for ${target.name}` };
}

// --- Forgot Password Flow ---
const RESET_TOKEN_TTL_MINUTES = 30;
const RESET_REQUEST_COOLDOWN_MS = 60 * 1000;

function hashResetToken(token: string) {
    return crypto.createHash("sha256").update(token).digest("hex");
}

async function getAppBaseUrl() {
    if (process.env.NEXT_PUBLIC_APP_URL) return process.env.NEXT_PUBLIC_APP_URL.replace(/\/$/, "");
    const h = await headers();
    const host = h.get("x-forwarded-host") || h.get("host") || "localhost:3000";
    const proto = h.get("x-forwarded-proto") || (host.startsWith("localhost") ? "http" : "https");
    return `${proto}://${host}`;
}

export type ForgotPasswordState = { status: "idle" | "sent" | "error"; message: string };

export async function requestPasswordReset(
    _prevState: ForgotPasswordState,
    formData: FormData
): Promise<ForgotPasswordState> {
    const email = ((formData.get("email") as string) || "").trim().toLowerCase();
    if (!email) {
        return { status: "error", message: "Please enter your email address." };
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return { status: "error", message: "Please enter a valid email address." };
    }

    const user = await db.query.users.findFirst({ where: sql`lower(${users.email}) = ${email}` });
    if (!user) {
        return { status: "error", message: "No account found with this email address. Please check and try again." };
    }
    if (user.status !== "ACTIVE") {
        return { status: "error", message: "This account is inactive. Please contact the centre for help." };
    }

    // Cooldown: don't send a new mail if one was requested in the last minute
    const recent = await db.query.passwordResetTokens.findFirst({
        where: and(
            eq(passwordResetTokens.userId, user.id),
            gte(passwordResetTokens.createdAt, new Date(Date.now() - RESET_REQUEST_COOLDOWN_MS))
        ),
    });
    if (recent) {
        return { status: "error", message: "A reset link was just sent to this email. Please check your inbox or wait a minute before trying again." };
    }

    // Invalidate any previous links, then issue a fresh one
    await db.delete(passwordResetTokens).where(eq(passwordResetTokens.userId, user.id));

    const token = crypto.randomBytes(32).toString("hex");
    await db.insert(passwordResetTokens).values({
        userId: user.id,
        tokenHash: hashResetToken(token),
        expiresAt: new Date(Date.now() + RESET_TOKEN_TTL_MINUTES * 60 * 1000),
    });

    const resetUrl = `${await getAppBaseUrl()}/reset-password?token=${token}`;
    const { sendPasswordResetEmail } = await import("./email");
    const result = await sendPasswordResetEmail(user.email, user.name, resetUrl, RESET_TOKEN_TTL_MINUTES);

    if (!result.success) {
        await db.delete(passwordResetTokens).where(eq(passwordResetTokens.userId, user.id));
        return { status: "error", message: "We couldn't send the reset email right now. Please try again later or contact the centre." };
    }

    return {
        status: "sent",
        message: `A password reset link has been sent to ${user.email}. Please check your inbox (and spam folder).`,
    };
}

// Returns the token row if the token is valid, unused and not expired
async function findValidResetToken(token: string) {
    if (!token || !/^[a-f0-9]{64}$/.test(token)) return null;
    const row = await db.query.passwordResetTokens.findFirst({
        where: eq(passwordResetTokens.tokenHash, hashResetToken(token)),
    });
    if (!row || row.usedAt || row.expiresAt.getTime() < Date.now()) return null;
    return row;
}

export async function verifyPasswordResetToken(token: string) {
    const row = await findValidResetToken(token);
    if (!row) return { valid: false as const };
    const user = await db.query.users.findFirst({ where: eq(users.id, row.userId), columns: { email: true, status: true } });
    if (!user || user.status !== "ACTIVE") return { valid: false as const };
    return { valid: true as const, email: user.email };
}

export type ResetPasswordState = { status: "idle" | "success" | "error"; message: string };

export async function resetPasswordWithToken(
    _prevState: ResetPasswordState,
    formData: FormData
): Promise<ResetPasswordState> {
    const token = (formData.get("token") as string) || "";
    const newPassword = (formData.get("newPassword") as string) || "";
    const confirmPassword = (formData.get("confirmPassword") as string) || "";

    if (!newPassword || !confirmPassword) return { status: "error", message: "Both fields are required." };
    const passwordError = validatePassword(newPassword);
    if (passwordError) return { status: "error", message: passwordError };
    if (newPassword !== confirmPassword) return { status: "error", message: "Passwords do not match." };

    const row = await findValidResetToken(token);
    if (!row) return { status: "error", message: "This reset link is invalid or has expired. Please request a new one." };

    // Mark used first (only if still unused) so the same link can't be replayed concurrently
    const claimed = await db.update(passwordResetTokens)
        .set({ usedAt: new Date() })
        .where(and(eq(passwordResetTokens.id, row.id), isNull(passwordResetTokens.usedAt)))
        .returning({ id: passwordResetTokens.id });
    if (claimed.length === 0) {
        return { status: "error", message: "This reset link has already been used. Please request a new one." };
    }

    const hashedPassword = await bcrypt.hash(newPassword, 10);
    await db.update(users).set({ passwordHash: hashedPassword }).where(eq(users.id, row.userId));

    // Clean up every token for this user
    await db.delete(passwordResetTokens).where(eq(passwordResetTokens.userId, row.userId));

    return { status: "success", message: "Your password has been reset. You can now log in with your new password." };
}

// --- Child Actions ---
export async function createChild(formData: FormData) {
    const session = await auth();
    if (session?.user?.role !== "ADMIN") return { message: "Unauthorized" };

    const name = formData.get("name") as string;
    const status = (formData.get("status") as "ACTIVE" | "INACTIVE") || "ACTIVE";
    const dob = (formData.get("dob") as string) || "";
    const gender = (formData.get("gender") as string) || "";
    const diagnosis = (formData.get("diagnosis") as string) || "";
    const parentId = (formData.get("parentId") as string) || "";

    const therapiesStr = (formData.get("therapies") as string) || "[]";
    const therapiesList = JSON.parse(therapiesStr);

    const validatedFields = ChildSchema.safeParse({
        name,
        status,
        dob,
        gender,
        diagnosis,
        parentId,
        therapies: therapiesList
    });

    if (!validatedFields.success) {
        return {
            message: "Validation Error",
            errors: validatedFields.error.flatten().fieldErrors
        };
    }

    const { name: vName, status: vStatus, dob: vDob, gender: vGender, diagnosis: vDiagnosis, parentId: vParentId, therapies: vTherapies } = validatedFields.data;

    // Validate that all therapies have a therapist assigned
    if (vTherapies && vTherapies.length > 0) {
        const therapiesWithoutTherapist = vTherapies.filter(
            t => !t.therapistId || t.therapistId === ""
        );

        if (therapiesWithoutTherapist.length > 0) {
            return {
                message: "Validation failed",
                errors: {
                    therapies: ["All selected therapies must have a therapist assigned"]
                }
            };
        }

        // Validate that all therapies have a session fee
        const therapiesWithoutFee = vTherapies.filter(
            t => !t.feePerSession || t.feePerSession === ""
        );

        if (therapiesWithoutFee.length > 0) {
            return {
                message: "Validation failed",
                errors: {
                    therapies: ["All selected therapies must have a session fee"]
                }
            };
        }
    }

    // Generate Case Number (Dynamic Unique ID)
    // Generate Case Number (Dynamic Unique ID)
    const currentYear = new Date().getFullYear().toString().slice(-2); // "24", "25", etc.
    const idPrefix = `WB-${currentYear}-CH`;

    // Find last child with this specific prefix
    const lastChild = await db.query.children.findFirst({
        where: like(children.caseNumber, `${idPrefix}-%`),
        orderBy: [desc(children.caseNumber)]
    });

    let nextSequence = "001";
    if (lastChild && lastChild.caseNumber) {
        const parts = lastChild.caseNumber.split('-');
        // Format is WB-YY-CH-XXX, so sequence is the last part (index 3)
        // Check if format matches length
        if (parts.length === 4) {
            const lastSeq = parseInt(parts[3]);
            if (!isNaN(lastSeq)) {
                nextSequence = String(lastSeq + 1).padStart(3, "0");
            }
        }
    }

    const nextCaseNumber = `${idPrefix}-${nextSequence}`;

    const [newChild] = await db.insert(children).values({
        name: vName,
        status: vStatus,
        dob: vDob,
        gender: vGender,
        diagnosis: vDiagnosis,
        parentId: vParentId || null,
        caseNumber: nextCaseNumber,
    }).returning({ id: children.id });

    if (newChild && vTherapies.length > 0) {
        await db.insert(childTherapies).values(
            vTherapies.map(t => ({
                childId: newChild.id,
                therapyId: t.therapyId,
                therapistId: t.therapistId,
                feePerSession: t.feePerSession
            }))
        );
    }

    revalidatePath("/childrens");
    revalidatePath("/settings");
    return { message: "Child created" };
}

// --- Backup Management ---
export async function getBackups() {
    const session = await auth();
    if (session?.user?.role !== "ADMIN") return [];

    const { getBackupDir } = await import("@/scripts/backup-db");
    const BACKUP_DIR = getBackupDir();
    if (!fs.existsSync(BACKUP_DIR)) return [];

    try {
        const files = fs.readdirSync(BACKUP_DIR);
        return files
            .filter(f => f.endsWith(".sql"))
            .map(file => {
                const stats = fs.statSync(path.join(BACKUP_DIR, file));
                return {
                    name: file,
                    size: stats.size,
                    createdAt: stats.mtime,
                };
            })
            .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    } catch (error) {
        console.error("Failed to read backups:", error);
        return [];
    }
}

export async function deleteBackupAction(fileName: string) {
    const session = await auth();
    if (session?.user?.role !== "ADMIN") return { success: false, message: "Unauthorized" };

    const { getBackupDir } = await import("@/scripts/backup-db");
    const BACKUP_DIR = getBackupDir();
    const filePath = path.join(BACKUP_DIR, fileName);
    if (!filePath.startsWith(BACKUP_DIR)) {
        return { success: false, message: "Invalid file path" };
    }

    try {
        if (fs.existsSync(filePath)) {
            fs.unlinkSync(filePath);
            revalidatePath("/settings/backups");
            return { success: true, message: "Backup deleted" };
        }
        return { success: false, message: "File not found" };
    } catch (error) {
        console.error("Failed to delete backup:", error);
        return { success: false, message: "Failed to delete backup" };
    }
}

export async function triggerBackupAction() {
    const session = await auth();
    if (session?.user?.role !== "ADMIN") return { success: false, message: "Unauthorized" };

    try {
        const { runBackup } = await import("@/scripts/backup-db");
        await runBackup();
        revalidatePath("/settings/backups");
        return { success: true, message: "Backup triggered successfully" };
    } catch (error) {
        console.error("Failed to trigger backup:", error);
        return { success: false, message: "Failed to trigger backup" };
    }
}

export async function updateChild(id: string, formData: FormData) {
    const session = await auth();
    if (session?.user?.role !== "ADMIN") return { message: "Unauthorized" };

    const name = formData.get("name") as string;
    const status = (formData.get("status") as "ACTIVE" | "INACTIVE") || "ACTIVE";
    const dob = (formData.get("dob") as string) || "";
    const gender = (formData.get("gender") as string) || "";
    const diagnosis = (formData.get("diagnosis") as string) || "";
    const parentId = (formData.get("parentId") as string) || "";

    const therapiesStr = (formData.get("therapies") as string) || "[]";
    const therapiesList = JSON.parse(therapiesStr);

    const validatedFields = ChildSchema.safeParse({
        name,
        status,
        dob,
        gender,
        diagnosis,
        parentId,
        therapies: therapiesList
    });

    if (!validatedFields.success) {
        return {
            message: "Validation Error",
            errors: validatedFields.error.flatten().fieldErrors
        };
    }

    const { name: vName, status: vStatus, dob: vDob, gender: vGender, diagnosis: vDiagnosis, parentId: vParentId, therapies: vTherapies } = validatedFields.data;

    // Validate that all therapies have a therapist assigned
    if (vTherapies && vTherapies.length > 0) {
        const therapiesWithoutTherapist = vTherapies.filter(
            t => !t.therapistId || t.therapistId === ""
        );

        if (therapiesWithoutTherapist.length > 0) {
            return {
                message: "Validation failed",
                errors: {
                    therapies: ["All selected therapies must have a therapist assigned"]
                }
            };
        }

        // Validate that all therapies have a session fee
        const therapiesWithoutFee = vTherapies.filter(
            t => !t.feePerSession || t.feePerSession === ""
        );

        if (therapiesWithoutFee.length > 0) {
            return {
                message: "Validation failed",
                errors: {
                    therapies: ["All selected therapies must have a session fee"]
                }
            };
        }
    }

    await db.update(children).set({
        name: vName,
        status: vStatus,
        dob: vDob,
        gender: vGender,
        diagnosis: vDiagnosis,
        parentId: vParentId,
    }).where(eq(children.id, id));

    // Update therapies: Delete all and re-insert (simplest strategy)
    await db.delete(childTherapies).where(eq(childTherapies.childId, id));

    if (vTherapies.length > 0) {
        await db.insert(childTherapies).values(
            vTherapies.map(t => ({
                childId: id,
                therapyId: t.therapyId,
                therapistId: t.therapistId,
                feePerSession: t.feePerSession
            }))
        );
    }

    revalidatePath("/childrens");
    revalidatePath("/settings");
    return { message: "Child updated" };
}

export async function deleteChild(id: string) {
    const session = await auth();
    if (session?.user?.role !== "ADMIN") return { message: "Unauthorized" };

    const blocker = await getChildDeleteBlocker(id);
    if (blocker) return { message: blocker };

    try {
        await db.delete(children).where(eq(children.id, id));
    } catch (e) {
        console.error("deleteChild error:", e);
        return { message: "Cannot delete this child. It still has records attached. Delete those first." };
    }

    revalidatePath("/settings");
    return { message: "Child deleted" };
}

// ----------------------------------------------------------------------
// GOAL ACTIONS
// ----------------------------------------------------------------------

export async function createGoal(formData: FormData) {
    try {
        const session = await auth();
        // Allow parents? Requirement says "therapist need goals page". Let's restrict to Therapist/Admin for now.
        if (!session?.user || session.user.role === "PARENT") {
            return { message: "Unauthorized: Only therapists/admins can create goals" };
        }

        const rawData = {
            title: formData.get("title") as string,
            childId: formData.get("childId") as string,
            therapyId: formData.get("therapyId") as string,
            startDate: formData.get("startDate") as string,
            endDate: formData.get("endDate") as string,
            objectives: formData.get("objectives") as string,
            status: (formData.get("status") as any) || "IN_PROGRESS",
        };

        const validatedFields = GoalSchema.safeParse(rawData);

        if (!validatedFields.success) {
            return {
                message: "Validation Error",
                errors: validatedFields.error.flatten().fieldErrors
            };
        }

        const { title, childId, therapyId, startDate, endDate, objectives, status } = validatedFields.data;

        // Parse objectives (it's a JSON stringified array)
        let objectivesList: string[] = [];
        try {
            objectivesList = JSON.parse(objectives);
        } catch (e) {
            objectivesList = [objectives];
        }

        // Filter out empty ones just in case
        const finalObjectives = objectivesList.filter(o => o.trim() !== "");

        if (finalObjectives.length === 0) {
            return { message: "At least one valid goal is required" };
        }

        // Create a separate goal record for each objective
        for (const objectiveText of finalObjectives) {
            await db.insert(goals).values({
                title: objectiveText, // Each objective becomes a separate goal with its own title
                childId,
                therapyId,
                therapistId: session.user.id,
                startDate: new Date(startDate).toISOString(),
                endDate: new Date(endDate).toISOString(),
                objectives: JSON.stringify([objectiveText]), // Keep as array for compatibility if needed elsewhere
                status: status as any
            });
        }

        revalidatePath("/goals");
        revalidatePath(`/childrens/${childId}`);
        return { message: `${finalObjectives.length} goals created successfully` };

    } catch (error) {
        console.error("createGoal error:", error);
        return { message: "Failed to create goal" };
    }
}

export async function updateGoal(formData: FormData) {
    try {
        const session = await auth();
        if (!session?.user || session.user.role === "PARENT") {
            return { message: "Unauthorized" };
        }

        const rawData = {
            id: formData.get("id") as string,
            title: formData.get("title") as string,
            childId: formData.get("childId") as string, // Might not update childId, but schema expects it if we use GoalSchema. UpdateGoalSchema usually partial?
            // UpdateGoalSchema extends partial GoalSchema and adds ID.
            // Let's grab what we can.
            therapyId: formData.get("therapyId") as string, // Might need to pass even if hidden or not changed
            startDate: formData.get("startDate") as string,
            endDate: formData.get("endDate") as string,
            objectives: formData.get("objectives") as string,
            status: formData.get("status") as any,
        };

        const validatedFields = UpdateGoalSchema.safeParse(rawData);

        if (!validatedFields.success) {
            return {
                message: "Validation Error",
                errors: validatedFields.error.flatten().fieldErrors
            };
        }

        const { id, title, startDate, endDate, objectives, status, childId, therapyId } = validatedFields.data;

        // When updating, we are updating a single specific goal record.
        // We use the first objective if titles aren't explicitly passed, or vice-versa.
        let finalTitle = title;
        if (!finalTitle && objectives) {
            try {
                const parsed = JSON.parse(objectives);
                if (Array.isArray(parsed) && parsed.length > 0) {
                    finalTitle = parsed[0];
                }
            } catch (e) { }
        }

        await db.update(goals).set({
            title: finalTitle || null,
            childId: childId || undefined,
            therapyId: therapyId || undefined,
            startDate: startDate ? new Date(startDate).toISOString() : undefined,
            endDate: endDate ? new Date(endDate).toISOString() : undefined,
            objectives: objectives || undefined,
            status: status as any,
            updatedAt: new Date()
        }).where(eq(goals.id, id));

        revalidatePath("/goals");
        if (childId) revalidatePath(`/childrens/${childId}`);

        return { message: "Goal updated successfully" };

    } catch (error) {
        console.error("updateGoal error:", error);
        return { message: "Failed to update goal" };
    }
}

export async function deleteGoal(id: string) {
    try {
        const session = await auth();
        if (!session?.user || session.user.role === "PARENT") {
            return { message: "Unauthorized" };
        }

        const blocker = await getGoalDeleteBlocker(id);
        if (blocker) return { message: blocker };

        await db.delete(goals).where(eq(goals.id, id));
        revalidatePath("/goals");
        return { message: "Goal deleted successfully" };
    } catch (error) {
        console.error("deleteGoal error:", error);
        return { message: "Failed to delete goal" };
    }
}

// ========================================
// Session Notes Actions
// ========================================

export async function createSessionNote(formData: FormData) {
    try {
        const session = await auth();
        if (!session?.user || session.user.role === "PARENT") {
            return { message: "Unauthorized" };
        }

        const validationResult = SessionNoteSchema.safeParse({
            childId: formData.get("childId"),
            therapyId: formData.get("therapyId"),
            date: formData.get("date"),
            goalsAddressed: formData.get("goalsAddressed"),
            activities: formData.get("activities"),
            littleWins: formData.get("littleWins"),
        });

        if (!validationResult.success) {
            return {
                message: "Validation failed",
                errors: formatZodErrors(validationResult.error),
            };
        }

        const { childId, therapyId, date, goalsAddressed, activities, littleWins } = validationResult.data;

        await db.insert(sessionNotes).values({
            childId,
            therapyId,
            therapistId: session.user.id,
            date,
            goalsAddressed: goalsAddressed || null,
            activities: activities ? JSON.stringify(activities) : null,
            littleWins: littleWins || null,
        });

        revalidatePath("/session-notes");
        return { message: "Session note created successfully" };
    } catch (error) {
        console.error("createSessionNote error:", error);
        return { message: "Failed to create session note" };
    }
}

export async function updateSessionNote(formData: FormData) {
    try {
        const session = await auth();
        if (!session?.user || session.user.role === "PARENT") {
            return { message: "Unauthorized" };
        }

        const validationResult = UpdateSessionNoteSchema.safeParse({
            id: formData.get("id"),
            childId: formData.get("childId"),
            therapyId: formData.get("therapyId"),
            date: formData.get("date"),
            goalsAddressed: formData.get("goalsAddressed"),
            activities: formData.get("activities"),
            littleWins: formData.get("littleWins"),
        });

        if (!validationResult.success) {
            return {
                message: "Validation failed",
                errors: formatZodErrors(validationResult.error),
            };
        }

        const { id, ...updateData } = validationResult.data;

        // Filter out undefined values and JSON stringify nested fields
        const filteredData: Record<string, any> = {};
        Object.entries(updateData).forEach(([key, value]) => {
            if (value !== undefined) {
                if (key === 'activities' && value !== null) {
                    filteredData[key] = JSON.stringify(value);
                } else {
                    filteredData[key] = value;
                }
            }
        });

        if (Object.keys(filteredData).length === 0) {
            return { message: "No fields to update" };
        }

        await db.update(sessionNotes)
            .set({
                ...filteredData,
                updatedAt: new Date(),
            })
            .where(and(
                eq(sessionNotes.id, id),
                eq(sessionNotes.therapistId, session.user.id)
            ));

        revalidatePath("/session-notes");
        return { message: "Session note updated successfully" };
    } catch (error) {
        console.error("updateSessionNote error:", error);
        return { message: "Failed to update session note" };
    }
}

export async function deleteSessionNote(id: string) {
    try {
        const session = await auth();
        if (!session?.user || session.user.role === "PARENT") {
            return { message: "Unauthorized" };
        }

        await db.delete(sessionNotes).where(
            and(
                eq(sessionNotes.id, id),
                eq(sessionNotes.therapistId, session.user.id)
            )
        );

        revalidatePath("/session-notes");
        return { message: "Session note deleted successfully" };
    } catch (error) {
        console.error("deleteSessionNote error:", error);
        return { message: "Failed to delete session note" };
    }
}


export async function markSessionNoteAsViewed(id: string) {
    try {
        const session = await auth();
        // Only parents trigger this tracking
        if (session?.user?.role !== "PARENT") return { success: false };

        await db.update(sessionNotes)
            .set({ parentViewedAt: new Date() })
            .where(eq(sessionNotes.id, id));

        revalidatePath("/session-notes");
        return { success: true };
    } catch (error) {
        console.error("markSessionNoteAsViewed error:", error);
        return { success: false };
    }
}

// ========================================
// Home Program Actions
// ========================================

export async function createHomeProgram(formData: FormData) {
    try {
        const session = await auth();
        if (!session?.user || session.user.role === "PARENT") {
            return { message: "Unauthorized" };
        }

        const rawTasksStr = formData.get("tasks") as string || "[]";
        const rawTasks = JSON.parse(rawTasksStr);

        const validated = HomeProgramSchema.safeParse({
            childId: formData.get("childId"),
            therapyId: formData.get("therapyId"),
            title: formData.get("title"),
            tasks: rawTasks,
            status: formData.get("status") || "ACTIVE",
        });

        if (!validated.success) {
            return {
                message: "Validation failed",
                errors: validated.error.flatten().fieldErrors,
            };
        }

        const { childId, therapyId, title, tasks, status } = validated.data;

        const [newProgram] = await db.insert(homePrograms).values({
            childId,
            therapyId,
            therapistId: session.user.id,
            title,
            status,
        }).returning({ id: homePrograms.id });

        if (newProgram && tasks.length > 0) {
            await db.insert(homeProgramTasks).values(
                tasks.map(t => ({
                    programId: newProgram.id,
                    description: t.description,
                    status: t.status || "PENDING",
                }))
            );
        }

        revalidatePath("/home-programs");
        revalidatePath(`/childrens/${childId}`);
        return { message: "Home program created successfully", id: newProgram?.id };
    } catch (error) {
        console.error("createHomeProgram error:", error);
        return { message: "Failed to create home program" };
    }
}

export async function updateHomeProgram(formData: FormData) {
    try {
        const session = await auth();
        if (!session?.user || session.user.role === "PARENT") {
            return { message: "Unauthorized" };
        }

        const id = formData.get("id") as string;
        const rawTasksStr = formData.get("tasks") as string || "[]";
        const rawTasks = JSON.parse(rawTasksStr);

        const validated = UpdateHomeProgramSchema.safeParse({
            id,
            childId: formData.get("childId"),
            therapyId: formData.get("therapyId"),
            title: formData.get("title"),
            tasks: rawTasks,
            status: formData.get("status"),
        });

        if (!validated.success) {
            return {
                message: "Validation failed",
                errors: validated.error.flatten().fieldErrors,
            };
        }

        const { childId, therapyId, title, tasks, status } = validated.data;

        await db.update(homePrograms).set({
            title,
            therapyId,
            status,
            updatedAt: new Date(),
        }).where(eq(homePrograms.id, id));

        // Fetch existing tasks to check if they've changed
        const existingTasks = await db.query.homeProgramTasks.findMany({
            where: eq(homeProgramTasks.programId, id),
            orderBy: [asc(homeProgramTasks.createdAt)]
        });

        // Check if tasks have actually changed
        const tasksChanged = tasks && (
            tasks.length !== existingTasks.length ||
            tasks.some((newTask: any, index: number) => {
                const existingTask = existingTasks[index];
                return !existingTask ||
                    newTask.description !== existingTask.description ||
                    newTask.status !== existingTask.status;
            })
        );

        // Only update tasks if they've actually changed
        // This preserves task IDs and prevents cascade deletion of submission tasks
        if (tasksChanged) {
            await db.delete(homeProgramTasks).where(eq(homeProgramTasks.programId, id));
            if (tasks && tasks.length > 0) {
                await db.insert(homeProgramTasks).values(
                    tasks.map(t => ({
                        programId: id,
                        description: t.description,
                        status: t.status,
                    }))
                );
            }
        }

        revalidatePath("/home-programs");
        if (childId) revalidatePath(`/childrens/${childId}`);
        return { message: "Home program updated successfully" };
    } catch (error) {
        console.error("updateHomeProgram error:", error);
        return { message: "Failed to update home program" };
    }
}

export async function deleteHomeProgram(id: string) {
    try {
        const session = await auth();
        if (!session?.user || session.user.role === "PARENT") {
            return { message: "Unauthorized" };
        }

        // Fetch program to get childId for revalidation
        const program = await db.query.homePrograms.findFirst({
            where: eq(homePrograms.id, id),
            columns: { childId: true }
        });

        const blocker = await getHomeProgramDeleteBlocker(id);
        if (blocker) return { message: blocker };

        await db.delete(homePrograms).where(eq(homePrograms.id, id));

        revalidatePath("/home-programs");
        if (program?.childId) revalidatePath(`/childrens/${program.childId}`);
        return { message: "Home program deleted successfully" };
    } catch (error) {
        console.error("deleteHomeProgram error:", error);
        return { message: "Failed to delete home program" };
    }
}

export async function updateHomeProgramTaskStatus(taskId: string, status: any) {
    try {
        const session = await auth();
        if (!session?.user) return { message: "Unauthorized" };

        await db.update(homeProgramTasks)
            .set({ status, updatedAt: new Date() })
            .where(eq(homeProgramTasks.id, taskId));

        revalidatePath("/home-programs");
        return { success: true };
    } catch (error) {
        console.error("updateHomeProgramTaskStatus error:", error);
        return { message: "Failed to update task status" };
    }
}

export async function submitHomeProgramReport(data: {
    programId: string;
    childId: string;
    date: string;
    tasks: {
        taskId: string;
        supportLevelId: number;
        supportLevelName: string;
        score: number;
    }[];
}) {
    const session = await auth();
    if (!session?.user || session.user.role !== "PARENT") {
        return { error: "Only parents can submit daily reports." };
    }

    try {
        const { submissionId } = await saveHomeProgramReport({ ...data, parentId: session.user.id! });

        revalidatePath(`/home-programs/${data.programId}`);
        revalidatePath("/home-programs");

        return { success: true, submissionId };
    } catch (error: any) {
        console.error("Failed to submit home program report:", error);
        return { error: error?.message || "Failed to submit report. Please try again." };
    }
}

// --- Staff Attendance Actions ---
export async function markStaffAttendance(formData: FormData) {
    const session = await auth();
    if (session?.user?.role !== "ADMIN") return { message: "Unauthorized" };

    const userId = formData.get("userId") as string;
    const dateStr = formData.get("date") as string;
    const status = (formData.get("status") as "PRESENT" | "ABSENT" | "LEAVE") || "PRESENT";
    const remarks = (formData.get("remarks") as string) || "";

    if (!userId || !dateStr) return { message: "Missing fields" };

    try {
        await db.insert(staffAttendance)
            .values({
                userId,
                date: dateStr,
                status,
                remarks
            })
            .onConflictDoUpdate({
                target: [staffAttendance.userId, staffAttendance.date],
                set: { status, remarks }
            });

        revalidatePath("/staff-attendance");
        return { message: "Attendance marked" };
    } catch (error) {
        console.error("markStaffAttendance error:", error);
        return { message: "Failed to mark attendance" };
    }
}

// --- Expense Actions ---
export async function addExpense(formData: FormData) {
    const session = await auth();
    if (session?.user?.role !== "ADMIN") return { message: "Unauthorized" };

    let title = formData.get("title") as string;
    const amount = parseFloat(formData.get("amount") as string);
    const dateStr = formData.get("date") as string;
    const category = (formData.get("category") as string) || "OTHER";
    const description = (formData.get("description") as string) || "";

    // If title is missing, use Category as title
    if (!title || title.trim() === "") {
        title = category.charAt(0) + category.slice(1).toLowerCase(); // e.g. "Salary"
    }

    if (isNaN(amount) || !dateStr) return { message: "Missing required fields" };

    try {
        await db.insert(expenses).values({
            title,
            amount: amount.toString(),
            date: dateStr,
            category,
            description
        });

        revalidatePath("/income-expense");
        return { message: "Expense added" };
    } catch (error) {
        console.error("addExpense error:", error);
        return { message: "Failed to add expense" };
    }
}

export async function updateExpense(id: string, formData: FormData) {
    const session = await auth();
    if (session?.user?.role !== "ADMIN") return { message: "Unauthorized" };

    let title = formData.get("title") as string;
    const amount = parseFloat(formData.get("amount") as string);
    const dateStr = formData.get("date") as string;
    const category = (formData.get("category") as string) || "OTHER";
    const description = (formData.get("description") as string) || "";

    // If title is missing, use Category as title
    if (!title || title.trim() === "") {
        title = category.charAt(0) + category.slice(1).toLowerCase();
    }

    if (isNaN(amount) || !dateStr) return { message: "Missing required fields" };

    try {
        await db.update(expenses)
            .set({
                title,
                amount: amount.toString(),
                date: dateStr,
                category,
                description
            })
            .where(eq(expenses.id, id));

        revalidatePath("/income-expense");
        return { message: "Expense updated" };
    } catch (error) {
        console.error("updateExpense error:", error);
        return { message: "Failed to update expense" };
    }
}

export async function deleteExpense(id: string) {
    const session = await auth();
    if (!session?.user || session.user.role !== "ADMIN") return { error: "Unauthorized" };

    try {
        await db.delete(expenses).where(eq(expenses.id, id));
        revalidatePath("/income-expense");
        return { message: "Expense deleted" };
    } catch (error) {
        console.error("Failed to delete expense:", error);
        return { error: "Failed to delete expense" };
    }
}

export async function addPayment(formData: FormData) {
    const session = await auth();
    if (!session?.user || session.user.role !== "ADMIN") return { error: "Unauthorized" };

    const childId = formData.get("childId") as string;
    const amount = parseFloat(formData.get("amount") as string);
    const date = formData.get("date") as string;
    const mode = formData.get("mode") as "CASH" | "UPI" | "BANK_TRANSFER";
    const remarks = formData.get("remarks") as string;

    if (!childId || isNaN(amount) || !date || !mode) {
        return { error: "Missing required fields" };
    }

    try {
        await db.insert(payments).values({
            childId,
            amount: amount.toString(),
            date: date,
            mode: mode,
            remarks: remarks || null,
        });

        revalidatePath("/fees");
        return { message: "Payment recorded" };
    } catch (error) {
        console.error("Failed to record payment:", error);
        return { error: "Failed to record payment" };
    }
}

export async function updatePayment(id: string, formData: FormData) {
    const session = await auth();
    if (!session?.user || session.user.role !== "ADMIN") return { error: "Unauthorized" };

    const amount = parseFloat(formData.get("amount") as string);
    const date = formData.get("date") as string;
    const mode = formData.get("mode") as "CASH" | "UPI" | "BANK_TRANSFER";
    const remarks = formData.get("remarks") as string;

    if (isNaN(amount) || !date || !mode) {
        return { error: "Missing required fields" };
    }

    try {
        await db.update(payments)
            .set({
                amount: amount.toString(),
                date: date,
                mode: mode,
                remarks: remarks || null,
            })
            .where(eq(payments.id, id));

        revalidatePath("/fees");
        return { message: "Payment updated" };
    } catch (error) {
        console.error("Failed to update payment:", error);
        return { error: "Failed to update payment" };
    }
}

export async function deletePayment(id: string) {
    const session = await auth();
    if (!session?.user || session.user.role !== "ADMIN") return { error: "Unauthorized" };

    try {
        await db.delete(payments).where(eq(payments.id, id));
        revalidatePath("/fees");
        return { message: "Payment deleted" };
    } catch (error) {
        console.error("Failed to delete payment:", error);
        return { error: "Failed to delete payment" };
    }
}

// --- Holiday Actions ---
export async function createHoliday(formData: FormData) {
    const session = await auth();
    if (session?.user?.role !== "ADMIN") return { message: "Unauthorized" };

    const rawData = {
        name: formData.get("name"),
        date: formData.get("date"),
        description: formData.get("description"),
    };

    const validated = CreateHolidaySchema.safeParse(rawData);

    if (!validated.success) {
        return {
            errors: validated.error.flatten().fieldErrors,
            message: "Validation Error",
        };
    }

    const { name, date: dateStr, description } = validated.data;

    // Validation: Check if sessions exist using "Wall Time" comparison
    // Sessions are stored as UTC dates that represent Wall Time.
    // e.g. 2025-01-01 10:00:00 UTC means "10:00 AM on Jan 1st"
    // So we just need to check if any session falls on this YYYY-MM-DD.
    // We can use the date string directly if we cast the timestamp column to date or use range.
    // Drizzle/Postgres: where(sql`DATE(date) = ${dateStr}`) might work but timezones are tricky.
    // Safer: check range [dateStr 00:00:00, dateStr 23:59:59] in terms of the stored UTC values.

    const startOfDay = new Date(`${dateStr}T00:00:00.000Z`);
    const endOfDay = new Date(`${dateStr}T23:59:59.999Z`);

    const existingSession = await db.query.sessions.findFirst({
        where: and(
            gte(sessions.date, startOfDay),
            lte(sessions.date, endOfDay),
            // eq(sessions.status, "SCHEDULED") // Only check scheduled? Or existing at all? User said "sessions exist". Safest is "SCHEDULED" or "COMPLETED". "CANCELLED" is fine.
            or(eq(sessions.status, "SCHEDULED"), eq(sessions.status, "COMPLETED"), eq(sessions.status, "RESCHEDULED"))
        )
    });

    if (existingSession) {
        return { message: "Cannot create holiday: Active sessions exist on this date. Please cancel or reschedule them first." };
    }

    try {
        await db.insert(holidays).values({
            name,
            date: dateStr, // Date string YYYY-MM-DD
            description,
        });

        revalidatePath("/admin/holidays");
        revalidatePath("/schedule");
        return { message: "Holiday created" };
    } catch (error) {
        console.error("Failed to create holiday:", error);
        return { message: "Failed to create holiday" };
    }
}

export async function deleteHoliday(id: string) {
    const session = await auth();
    if (session?.user?.role !== "ADMIN") return { message: "Unauthorized" };

    try {
        await db.delete(holidays).where(eq(holidays.id, id));
        revalidatePath("/admin/holidays");
        revalidatePath("/schedule");
        return { message: "Holiday deleted" };
    } catch (error) {
        console.error("Failed to delete holiday:", error);
        return { message: "Failed to delete holiday" };
    }
}

// --- Notification Actions ---
export async function createNotification(formData: FormData) {
    try {
        const session = await auth();
        if (!session?.user || session.user.role === "PARENT" || session.user.role === "ATTENDER") {
            return { message: "Unauthorized" };
        }

        const rawRecipientIdsStr = (formData.get("recipientIds") as string) || "[]";
        let rawRecipientIds: string[] = [];
        try {
            rawRecipientIds = JSON.parse(rawRecipientIdsStr);
        } catch (e) {
            rawRecipientIds = [];
        }

        const rawDescription = ((formData.get("description") as string) || "").replace(/<script[\s\S]*?<\/script>/gi, "");

        const validatedFields = NotificationSchema.safeParse({
            title: formData.get("title") as string,
            description: rawDescription,
            recipientIds: rawRecipientIds,
        });

        if (!validatedFields.success) {
            return {
                message: "Validation Error",
                errors: validatedFields.error.flatten().fieldErrors,
            };
        }

        const { title, description, recipientIds } = validatedFields.data;

        // Enforce role-based recipient restrictions server-side, never trust client selection
        const allowedRecipientIds = new Set<string>();

        if (session.user.role === "ADMIN") {
            const eligible = await db.query.users.findMany({
                where: or(eq(users.role, "PARENT"), eq(users.role, "THERAPIST")),
                columns: { id: true },
            });
            eligible.forEach(u => allowedRecipientIds.add(u.id));
        } else if (session.user.role === "THERAPIST") {
            const assigned = await db.query.childTherapies.findMany({
                where: eq(childTherapies.therapistId, session.user.id),
                with: { child: true },
            });
            assigned.forEach(a => {
                if (a.child.parentId) allowedRecipientIds.add(a.child.parentId);
            });
        }

        const filteredRecipientIds = recipientIds.filter(id => allowedRecipientIds.has(id));

        if (filteredRecipientIds.length === 0) {
            return { message: "No valid recipients selected" };
        }

        const [newNotification] = await db.insert(notifications).values({
            title,
            description,
            senderId: session.user.id,
        }).returning({ id: notifications.id });

        await db.insert(notificationRecipients).values(
            filteredRecipientIds.map(userId => ({
                notificationId: newNotification.id,
                userId,
            }))
        );

        revalidatePath("/notifications");
        return { message: "Notification sent" };
    } catch (error) {
        console.error("createNotification error:", error);
        return { message: "Failed to send notification" };
    }
}

export async function deleteNotification(id: string) {
    const session = await auth();
    if (session?.user?.role !== "ADMIN") return { message: "Unauthorized" };

    try {
        await db.delete(notifications).where(eq(notifications.id, id));
        revalidatePath("/notifications");
        return { message: "Notification deleted" };
    } catch (error) {
        console.error("deleteNotification error:", error);
        return { message: "Failed to delete notification" };
    }
}
