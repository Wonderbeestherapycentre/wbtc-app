"use client";
import Select from "@/components/ui/Select";

import { useState, useEffect } from "react";
import { useRouter } from "next/navigation";
import { format, endOfMonth, parseISO } from "date-fns";
import { Calendar, Clock, RotateCcw, User, Baby, Activity, ArrowLeft } from "lucide-react";
import Link from "next/link";
import { createSession, createMonthlySchedule, previewMonthlySchedule, updateSession } from "@/lib/actions";
import { getISTDateString, getISTTimeString } from "@/lib/utils/timezone";
import { hasSpecialization } from "@/lib/specialization";
import ConfirmModal from "@/components/ConfirmModal";

interface Child {
    id: string;
    name: string;
    therapyTypes?: {
        therapyId: string;
        therapistId: string;
        therapy: { name: string };
        therapist: { name: string };
    }[];
}

interface ScheduleSessionFormProps {
    children: Child[];
    allTherapists?: any[];
    sessionToEdit?: any;
}

export default function ScheduleSessionForm({ children, allTherapists, sessionToEdit }: ScheduleSessionFormProps) {
    const router = useRouter();

    const [mode, setMode] = useState<"SINGLE" | "MONTHLY">("SINGLE");
    const [selectedChildId, setSelectedChildId] = useState(sessionToEdit ? sessionToEdit.child.id : "");
    const [selectedTherapyId, setSelectedTherapyId] = useState(sessionToEdit ? sessionToEdit.therapy.id : "");
    const [selectedTherapistId, setSelectedTherapistId] = useState(sessionToEdit ? sessionToEdit.therapist.id : "");
    const [date, setDate] = useState(sessionToEdit ? getISTDateString(new Date(sessionToEdit.date)) : format(new Date(), "yyyy-MM-dd"));
    const [startTime, setStartTime] = useState(sessionToEdit ? getISTTimeString(new Date(sessionToEdit.date)) : "09:00");
    const [duration, setDuration] = useState(String(sessionToEdit?.durationMinutes || "45"));
    const [status, setStatus] = useState<"SCHEDULED" | "COMPLETED" | "CANCELLED" | "RESCHEDULED">(sessionToEdit?.status || "SCHEDULED");

    // Edit: original slot, to detect a reschedule (date or time changed).
    const originalDate = sessionToEdit ? getISTDateString(new Date(sessionToEdit.date)) : "";
    const originalTime = sessionToEdit ? getISTTimeString(new Date(sessionToEdit.date)) : "";
    const originalStatus = sessionToEdit?.status || "SCHEDULED";
    const attendance: "PRESENT" | "ABSENT" | "EXCUSED" | null = sessionToEdit?.attendance ?? null;
    const isRescheduling = !!sessionToEdit && (date !== originalDate || startTime !== originalTime);
    // Missed session (Absent/Excused) → reschedule keeps the original and creates a new linked one.
    const keepsOriginal = attendance === "ABSENT" || attendance === "EXCUSED";
    // Already rescheduled once → its date/time can't change again (edit the new session instead).
    const alreadyRescheduledTo: Date | null = sessionToEdit?.rescheduleToDate ? new Date(sessionToEdit.rescheduleToDate) : null;
    const rescheduledFrom: Date | null = sessionToEdit?.rescheduleFromDate ? new Date(sessionToEdit.rescheduleFromDate) : null;
    const [isRescheduleConfirmOpen, setIsRescheduleConfirmOpen] = useState(false);

    // Changing the date/time makes it a reschedule; moving it back restores the original status.
    useEffect(() => {
        if (!sessionToEdit) return;
        setStatus(isRescheduling ? "RESCHEDULED" : originalStatus);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [isRescheduling]);
    const [endDate, setEndDate] = useState(format(endOfMonth(new Date()), "yyyy-MM-dd"));
    // Last day of the start date's month — end date can't go past this
    const maxEndDate = date ? format(endOfMonth(parseISO(date)), "yyyy-MM-dd") : "";

    const handleStartDateChange = (value: string) => {
        setDate(value);
        if (!value) return;
        const monthEnd = format(endOfMonth(parseISO(value)), "yyyy-MM-dd");
        // Keep end date inside the new start date's month
        if (!endDate || endDate < value || endDate > monthEnd) {
            setEndDate(monthEnd);
        }
    };
    const [selectedDays, setSelectedDays] = useState<number[]>([]);
    const [isPending, setIsPending] = useState(false);
    const [message, setMessage] = useState("");
    const [preview, setPreview] = useState<{ date: string; skipReason?: "PAST" | "HOLIDAY"; holidayName?: string }[] | null>(null);

    const handleTherapyChange = (therapyId: string) => {
        setSelectedTherapyId(therapyId);
        const child = children.find(c => c.id === selectedChildId);
        const therapyType = child?.therapyTypes?.find(t => t.therapyId === therapyId);
        if (therapyType) {
            setSelectedTherapistId(therapyType.therapistId);
        }
    };

    const handleChildChange = (childId: string) => {
        setSelectedChildId(childId);
        const child = children.find(c => c.id === childId);
        if (child?.therapyTypes?.length) {
            const first = child.therapyTypes[0];
            setSelectedTherapyId(first.therapyId);
            setSelectedTherapistId(first.therapistId);
        } else {
            setSelectedTherapyId("");
            setSelectedTherapistId("");
        }
    };

    // Weekdays (0=Sun..6=Sat) that actually fall between start date and end date
    const availableDays = (() => {
        const set = new Set<number>();
        if (!date || !endDate || endDate < date) return set;
        let d = parseISO(date);
        const last = parseISO(endDate);
        while (d <= last && set.size < 7) {
            set.add(d.getDay());
            d = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1);
        }
        return set;
    })();

    // Drop any selected days that are no longer inside the date range
    useEffect(() => {
        setSelectedDays(prev => {
            const next = prev.filter(d => availableDays.has(d));
            return next.length === prev.length ? prev : next;
        });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [date, endDate]);

    const toggleDay = (day: number) => {
        setSelectedDays(prev =>
            prev.includes(day) ? prev.filter(d => d !== day) : [...prev, day]
        );
    };

    const buildFormData = () => {
        const formData = new FormData();
        formData.append("childId", selectedChildId);
        formData.append("therapistId", selectedTherapistId);
        formData.append("therapyId", selectedTherapyId);
        formData.append("durationMinutes", duration);
        formData.append("status", status);
        return formData;
    };

    const isRecurring = mode === "MONTHLY" && !sessionToEdit;

    // Any change to the inputs invalidates the preview
    useEffect(() => {
        setPreview(null);
    }, [mode, selectedChildId, selectedTherapyId, selectedTherapistId, date, endDate, startTime, duration, selectedDays]);

    const handlePreview = async () => {
        setIsPending(true);
        setMessage("");
        try {
            const formData = buildFormData();
            formData.append("startTime", startTime);
            formData.append("startDate", date);
            formData.append("endDate", endDate);
            formData.append("selectedDays", JSON.stringify(selectedDays));
            const res = await previewMonthlySchedule(formData);
            if (res.message !== "ok") {
                setMessage(res.message);
                return;
            }
            setPreview(res.items);
        } catch (error) {
            console.error('Preview error:', error);
            setMessage("Something went wrong");
        } finally {
            setIsPending(false);
        }
    };

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();

        // Recurring: first show the preview, save only after confirm
        if (isRecurring && !preview) {
            await handlePreview();
            return;
        }

        // Reschedule: confirm in a popup first (status change + attendance reset).
        if (isRescheduling) {
            setIsRescheduleConfirmOpen(true);
            return;
        }

        await save();
    };

    const save = async () => {
        setIsPending(true);
        setMessage("");

        const formData = buildFormData();

        try {
            let res;
            if (sessionToEdit) {
                formData.append("date", date);
                formData.append("time", startTime);
                res = await updateSession(sessionToEdit.id, formData);
            } else if (mode === "SINGLE") {
                formData.append("date", date);
                formData.append("time", startTime);
                res = await createSession(formData);
            } else {
                formData.append("startTime", startTime);
                formData.append("startDate", date);
                formData.append("endDate", endDate);
                formData.append("selectedDays", JSON.stringify(selectedDays));
                res = await createMonthlySchedule(formData);
            }

            if (res.message.toLowerCase().includes("success") || res.message.toLowerCase().includes("updated") || res.message.toLowerCase().includes("scheduled")) {
                router.push("/schedule");
                router.refresh();
            } else {
                setMessage(res.message);
                if ('errors' in res) {
                    console.error('Validation errors:', res.errors);
                }
            }
        } catch (error) {
            console.error('Submit error:', error);
            setMessage("Something went wrong");
        } finally {
            setIsPending(false);
            setIsRescheduleConfirmOpen(false);
        }
    };

    const formatSlot = (d: string, t: string) => {
        if (!d || !t) return "";
        const [h, m] = t.split(":").map(Number);
        const dt = parseISO(d);
        dt.setHours(h, m, 0, 0);
        return format(dt, "EEE, dd MMM yyyy 'at' hh:mm a");
    };

    const attendanceLabel = attendance ? attendance.charAt(0) + attendance.slice(1).toLowerCase() : "";
    const rescheduleDescription = keepsOriginal
        ? [
            `A new session will be created on ${formatSlot(date, startTime)} with status Rescheduled.`,
            `The original session on ${formatSlot(originalDate, originalTime)} stays as it is (${attendanceLabel}) and is the one billed — the new session is not billed.`,
            `Both will show where they were rescheduled from / to.`,
        ].join(" ")
        : [
            `Move this session from ${formatSlot(originalDate, originalTime)} to ${formatSlot(date, startTime)}.`,
            `Status will change to Rescheduled.`,
            attendance ? `The ${attendanceLabel} attendance will be removed, so attendance can be marked again for the new date.` : "",
        ].filter(Boolean).join(" ");

    const selectedChild = children.find(c => c.id === selectedChildId);

    return (
        <div className="w-full animate-fade-in">
            <Link
                href="/schedule"
                className="inline-flex items-center gap-2 text-sm font-bold text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 mb-4 transition-colors"
            >
                <ArrowLeft className="w-4 h-4" />
                Back to Schedule
            </Link>

            <div className="bg-white dark:bg-neutral-900 rounded-2xl overflow-hidden shadow-2xl border border-gray-100 dark:border-neutral-800">
                <div className="p-4 md:p-6 border-b border-gray-100 dark:border-neutral-800 bg-gray-50/50 dark:bg-neutral-900">
                    <h3 className="text-xl font-bold text-gray-900 dark:text-white">
                        {sessionToEdit ? "Reschedule Session" : "Schedule Sessions"}
                    </h3>
                    <p className="text-sm text-gray-500 dark:text-gray-400 mt-1">
                        {sessionToEdit ? "Modify appointment details" : "Create therapy appointments"}
                    </p>
                </div>

                <form onSubmit={handleSubmit} className="p-4 md:p-6 space-y-4">
                    {(rescheduledFrom || alreadyRescheduledTo) && (
                        <div className="rounded-xl border border-purple-200 dark:border-purple-900/50 bg-purple-50 dark:bg-purple-950/20 px-4 py-3 text-sm text-purple-800 dark:text-purple-300 space-y-0.5">
                            {rescheduledFrom && (
                                <p>
                                    <span className="font-bold">Rescheduled from</span> {format(rescheduledFrom, "EEE, dd MMM yyyy, hh:mm a")}
                                    <span className="text-xs text-purple-600 dark:text-purple-400"> · not billed (the original session is billed)</span>
                                </p>
                            )}
                            {alreadyRescheduledTo && (
                                <p>
                                    <span className="font-bold">Rescheduled to</span> {format(alreadyRescheduledTo, "EEE, dd MMM yyyy, hh:mm a")}
                                    <span className="text-xs text-purple-600 dark:text-purple-400"> · this session can't be edited; edit the new session instead</span>
                                </p>
                            )}
                        </div>
                    )}
                    {/* Mode Toggle */}
                    {!sessionToEdit && (
                        <div className="flex p-1 bg-gray-100 dark:bg-neutral-800 rounded-xl md:max-w-md">
                            <button
                                type="button"
                                onClick={() => setMode("SINGLE")}
                                className={`flex-1 flex items-center justify-center gap-2 py-2 px-4 rounded-lg text-sm font-medium transition-all ${mode === "SINGLE"
                                    ? "bg-white dark:bg-neutral-700 text-blue-600 shadow-sm"
                                    : "text-gray-500 dark:text-gray-400 hover:text-gray-700"
                                    }`}
                            >
                                <Calendar className="w-4 h-4" />
                                Single
                            </button>
                            <button
                                type="button"
                                onClick={() => setMode("MONTHLY")}
                                className={`flex-1 flex items-center justify-center gap-2 py-2 px-4 rounded-lg text-sm font-medium transition-all ${mode === "MONTHLY"
                                    ? "bg-white dark:bg-neutral-700 text-blue-600 shadow-sm"
                                    : "text-gray-500 dark:text-gray-400 hover:text-gray-700"
                                    }`}
                            >
                                <RotateCcw className="w-4 h-4" />
                                Monthly Recurring
                            </button>
                        </div>
                    )}

                    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 items-start">
                        {/* Child Selection */}
                        <div>
                            <label className="block text-sm font-semibold mb-1.5 text-gray-700 dark:text-gray-300">Child</label>
                            <div className="relative">
                                <Baby className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
                                <Select
                                    required
                                    disabled={!!sessionToEdit}
                                    value={selectedChildId}
                                    onChange={(e) => handleChildChange(e.target.value)}
                                    className={`w-full pl-10 pr-4 py-2.5 bg-gray-50 dark:bg-neutral-800 border-none rounded-xl focus:ring-2 focus:ring-blue-500 transition-all appearance-none ${sessionToEdit ? 'opacity-70 cursor-not-allowed' : ''}`}
                                >
                                    <option value="">Select Child</option>
                                    {children.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                                </Select>
                            </div>
                        </div>

                        {selectedChild && (
                            <>
                                {/* Therapy Selection */}
                                <div>
                                    <label className="block text-sm font-semibold mb-1.5 text-gray-700 dark:text-gray-300">Therapy Type</label>
                                    <div className="relative">
                                        <Activity className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
                                        <Select
                                            required
                                            value={selectedTherapyId}
                                            onChange={(e) => handleTherapyChange(e.target.value)}
                                            className="w-full pl-10 pr-4 py-2.5 bg-gray-50 dark:bg-neutral-800 border-none rounded-xl focus:ring-2 focus:ring-blue-500 transition-all appearance-none"
                                        >
                                            <option value="">Select Therapy</option>
                                            {selectedChild.therapyTypes?.map(t => (
                                                <option key={t.therapyId} value={t.therapyId}>{t.therapy.name}</option>
                                            ))}
                                        </Select>
                                    </div>
                                </div>

                                {/* Therapist */}
                                <div>
                                    <label className="block text-sm font-semibold mb-1.5 text-gray-700 dark:text-gray-300">Therapist</label>
                                    <div className="relative">
                                        <User className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
                                        <Select
                                            required
                                            value={selectedTherapistId}
                                            onChange={(e) => setSelectedTherapistId(e.target.value)}
                                            className="w-full pl-10 pr-4 py-2.5 bg-gray-50 dark:bg-neutral-800 border-none rounded-xl focus:ring-2 focus:ring-blue-500 transition-all appearance-none"
                                        >
                                            <option value="">Select Therapist</option>
                                            {/* Show assigned therapist first if available */}
                                            {selectedChild.therapyTypes?.find(t => t.therapyId === selectedTherapyId) && (
                                                <optgroup label="Assigned">
                                                    {selectedChild.therapyTypes
                                                        .filter(t => t.therapyId === selectedTherapyId)
                                                        .map(t => (
                                                            <option key={`assigned-${t.therapistId}`} value={t.therapistId}>{t.therapist.name}</option>
                                                        ))
                                                    }
                                                </optgroup>
                                            )}
                                            {/* Show other eligible therapists */}
                                            <optgroup label="Other Qualified Therapists">
                                                {allTherapists?.filter(t => hasSpecialization(t.specialization, selectedTherapyId))
                                                    .filter(t => !selectedChild.therapyTypes?.some(st => st.therapistId === t.id && st.therapyId === selectedTherapyId))
                                                    .map(t => (
                                                        <option key={`other-${t.id}`} value={t.id}>{t.name}</option>
                                                    ))}
                                            </optgroup>
                                        </Select>
                                    </div>
                                    {!sessionToEdit && <p className="text-[10px] text-gray-400 mt-1 italic">Therapist is automatically assigned based on therapy type</p>}
                                </div>
                            </>
                        )}

                        <div className="grid grid-cols-2 gap-4 md:contents">
                            <div>
                                <label className="block text-sm font-semibold mb-1.5 text-gray-700 dark:text-gray-300">
                                    {mode === "SINGLE" ? "Date" : "Start Date"}
                                </label>
                                <input
                                    type="date"
                                    required
                                    value={date}
                                    disabled={!!alreadyRescheduledTo}
                                    onChange={(e) => handleStartDateChange(e.target.value)}
                                    className={`w-full px-4 py-2.5 bg-gray-50 dark:bg-neutral-800 border-none rounded-xl focus:ring-2 focus:ring-blue-500 transition-all ${alreadyRescheduledTo ? "opacity-70 cursor-not-allowed" : ""}`}
                                />
                            </div>
                            {mode === "MONTHLY" && !sessionToEdit && (
                                <div>
                                    <label className="block text-sm font-semibold mb-1.5 text-gray-700 dark:text-gray-300">End Date</label>
                                    <input
                                        type="date"
                                        required
                                        min={date}
                                        max={maxEndDate}
                                        value={endDate}
                                        onChange={(e) => setEndDate(e.target.value)}
                                        className="w-full px-4 py-2.5 bg-gray-50 dark:bg-neutral-800 border-none rounded-xl focus:ring-2 focus:ring-blue-500 transition-all"
                                    />
                                </div>
                            )}
                        </div>

                        <div className="grid grid-cols-2 gap-4 md:contents">
                            <div>
                                <label className="block text-sm font-semibold mb-1.5 text-gray-700 dark:text-gray-300">Start Time</label>
                                <div className="relative">
                                    <Clock className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
                                    <Select
                                        required
                                        value={startTime}
                                        disabled={!!alreadyRescheduledTo}
                                        onChange={(e) => setStartTime(e.target.value)}
                                        className={`w-full pl-10 pr-4 py-2.5 bg-gray-50 dark:bg-neutral-800 border-none rounded-xl focus:ring-2 focus:ring-blue-500 transition-all appearance-none ${alreadyRescheduledTo ? "opacity-70 cursor-not-allowed" : ""}`}
                                    >
                                        {(() => {
                                            const options = [];
                                            let current = new Date();
                                            current.setHours(9, 0, 0, 0);

                                            const endTime = new Date();
                                            endTime.setHours(19, 45, 0, 0);

                                            while (current <= endTime) {
                                                const hour = current.getHours();
                                                const minute = current.getMinutes();

                                                if (hour === 11 && minute === 15) {
                                                    current.setMinutes(30);
                                                }

                                                const currentHour = current.getHours();
                                                const currentMinute = current.getMinutes();
                                                const timeString = `${currentHour.toString().padStart(2, '0')}:${currentMinute.toString().padStart(2, '0')}`;
                                                const displayTime = format(current, "hh:mm a");

                                                options.push(
                                                    <option key={timeString} value={timeString}>
                                                        {displayTime}
                                                    </option>
                                                );

                                                current.setMinutes(current.getMinutes() + 45);
                                            }
                                            return options;
                                        })()}
                                    </Select>
                                </div>
                            </div>
                            <div>
                                <label className="block text-sm font-semibold mb-1.5 text-gray-700 dark:text-gray-300">Duration</label>
                                <div className="relative">
                                    <Clock className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
                                    <Select
                                        value={duration}
                                        onChange={(e) => setDuration(e.target.value)}
                                        className="w-full pl-10 pr-4 py-2.5 bg-gray-50 dark:bg-neutral-800 border-none rounded-xl focus:ring-2 focus:ring-blue-500 transition-all appearance-none"
                                    >
                                        <option value="30">30 min</option>
                                        <option value="45">45 min</option>
                                        <option value="60">60 min</option>
                                        <option value="90">90 min</option>
                                    </Select>
                                </div>
                            </div>
                            {sessionToEdit && (
                                <div>
                                    <label className="block text-sm font-semibold mb-1.5 text-gray-700 dark:text-gray-300">Status</label>
                                    <Select
                                        value={status}
                                        onChange={(e) => setStatus(e.target.value as any)}
                                        disabled={isRescheduling}
                                        className={`w-full px-4 py-2.5 bg-gray-50 dark:bg-neutral-800 border-none rounded-xl focus:ring-2 focus:ring-blue-500 transition-all appearance-none ${isRescheduling ? "opacity-70 cursor-not-allowed" : ""}`}
                                    >
                                        <option value="SCHEDULED">Scheduled</option>
                                        <option value="COMPLETED">Completed</option>
                                        <option value="CANCELLED">Cancelled</option>
                                        <option value="RESCHEDULED">Rescheduled</option>
                                    </Select>
                                    {isRescheduling && (
                                        <p className="text-[10px] text-purple-600 mt-1">
                                            {keepsOriginal
                                                ? "Date/time changed — a new Rescheduled session will be created"
                                                : "Date/time changed — will be saved as Rescheduled"}
                                        </p>
                                    )}
                                </div>
                            )}
                            {sessionToEdit && (
                                <div>
                                    <label className="block text-sm font-semibold mb-1.5 text-gray-700 dark:text-gray-300">Attendance</label>
                                    <div className="w-full px-4 py-2.5 bg-gray-50 dark:bg-neutral-800 rounded-xl flex items-center gap-2 min-h-[42px]">
                                        <span className={`px-2.5 py-0.5 rounded-full text-xs font-bold uppercase tracking-wide ${attendance === "PRESENT"
                                            ? "bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400"
                                            : attendance === "ABSENT"
                                                ? "bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400"
                                                : attendance === "EXCUSED"
                                                    ? "bg-yellow-100 text-yellow-700 dark:bg-yellow-900/30 dark:text-yellow-400"
                                                    : "bg-gray-200 text-gray-600 dark:bg-neutral-700 dark:text-gray-300"
                                            } ${isRescheduling && attendance && !keepsOriginal ? "line-through opacity-60" : ""}`}>
                                            {attendance ?? "Not marked"}
                                        </span>
                                        {isRescheduling && attendance && !keepsOriginal && (
                                            <span className="text-[10px] text-purple-600">will be cleared</span>
                                        )}
                                        {isRescheduling && keepsOriginal && (
                                            <span className="text-[10px] text-purple-600">kept on the original session</span>
                                        )}
                                    </div>
                                    <p className="text-[10px] text-gray-400 mt-1">Marked from the Attendance page</p>
                                </div>
                            )}
                        </div>

                        {mode === "MONTHLY" && !sessionToEdit && (
                            <div className="lg:col-span-2 animate-slide-up">
                                <div>
                                    <label className="block text-sm font-semibold mb-1.5 text-gray-700 dark:text-gray-300">On Days</label>
                                    <div className="flex flex-wrap gap-2">
                                        {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((label, i) => {
                                            const dayVal = (i + 1) % 7;
                                            const isSelected = selectedDays.includes(dayVal);
                                            const isAvailable = availableDays.has(dayVal);
                                            return (
                                                <button
                                                    key={label}
                                                    type="button"
                                                    disabled={!isAvailable}
                                                    onClick={() => toggleDay(dayVal)}
                                                    className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition-all ${!isAvailable
                                                        ? "bg-gray-100 dark:bg-neutral-800/50 border-gray-100 dark:border-neutral-800 text-gray-300 dark:text-neutral-600 cursor-not-allowed"
                                                        : isSelected
                                                            ? "bg-blue-600 border-blue-600 text-white"
                                                            : "bg-white dark:bg-neutral-800 border-gray-200 dark:border-neutral-700 text-gray-600 dark:text-gray-300 hover:border-blue-400"
                                                        }`}
                                                >
                                                    {label}
                                                </button>
                                            );
                                        })}
                                    </div>
                                </div>
                            </div>
                        )}
                    </div>

                    {message && (
                        <div className={`p-4 rounded-xl text-sm font-medium ${message.toLowerCase().includes("success") || message.toLowerCase().includes("updated") ? "bg-green-50 text-green-700" : "bg-red-50 text-red-700"}`}>
                            {message}
                        </div>
                    )}

                    {isRecurring && preview && (() => {
                        const toCreate = preview.filter(p => !p.skipReason);
                        const skipped = preview.filter(p => p.skipReason);
                        const therapyName = selectedChild?.therapyTypes?.find(t => t.therapyId === selectedTherapyId)?.therapy.name;
                        const therapistName =
                            selectedChild?.therapyTypes?.find(t => t.therapistId === selectedTherapistId)?.therapist.name ||
                            allTherapists?.find(t => t.id === selectedTherapistId)?.name;
                        const [h, m] = startTime.split(":").map(Number);
                        const timeLabel = format(new Date(2000, 0, 1, h, m), "hh:mm a");
                        return (
                            <div className="rounded-xl border border-blue-100 dark:border-blue-900/40 bg-blue-50/50 dark:bg-blue-950/20 p-4 space-y-3 animate-slide-up">
                                <div>
                                    <h4 className="text-sm font-bold text-gray-900 dark:text-white">Preview</h4>
                                    <p className="text-xs text-gray-600 dark:text-gray-400 mt-0.5">
                                        {selectedChild?.name}
                                        {therapyName ? ` · ${therapyName}` : ""}
                                        {therapistName ? ` · ${therapistName}` : ""}
                                        {` · ${timeLabel} · ${duration} min`}
                                    </p>
                                </div>

                                <p className="text-sm font-semibold text-gray-800 dark:text-gray-200">
                                    {toCreate.length} session{toCreate.length === 1 ? "" : "s"} will be created
                                    {skipped.length > 0 && <span className="font-normal text-gray-500"> · {skipped.length} skipped</span>}
                                </p>

                                <div className="flex flex-wrap gap-2">
                                    {preview.map(p => {
                                        const label = format(parseISO(p.date), "EEE, dd MMM");
                                        if (!p.skipReason) {
                                            return (
                                                <span key={p.date} className="px-2.5 py-1 rounded-lg text-xs font-semibold bg-white dark:bg-neutral-800 border border-blue-200 dark:border-blue-900 text-blue-700 dark:text-blue-300">
                                                    {label}
                                                </span>
                                            );
                                        }
                                        return (
                                            <span
                                                key={p.date}
                                                title={p.skipReason === "HOLIDAY" ? `Holiday: ${p.holidayName}` : "Date/time already passed"}
                                                className="px-2.5 py-1 rounded-lg text-xs font-semibold bg-gray-100 dark:bg-neutral-800/50 border border-gray-200 dark:border-neutral-800 text-gray-400 line-through"
                                            >
                                                {label} · {p.skipReason === "HOLIDAY" ? p.holidayName || "Holiday" : "Past"}
                                            </span>
                                        );
                                    })}
                                </div>
                            </div>
                        );
                    })()}

                    <div className="pt-4 border-t border-gray-100 dark:border-neutral-800 flex flex-col-reverse md:flex-row justify-end gap-3">
                        {isRecurring && preview && (
                            <button
                                type="button"
                                disabled={isPending}
                                onClick={() => setPreview(null)}
                                className="w-full md:w-auto px-6 py-3 bg-white dark:bg-neutral-800 border border-gray-200 dark:border-neutral-700 text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-neutral-700 rounded-xl font-bold transition-all"
                            >
                                Edit
                            </button>
                        )}
                        <button
                            type="submit"
                            disabled={
                                isPending ||
                                !!alreadyRescheduledTo ||
                                !selectedChildId ||
                                (mode === "MONTHLY" && (selectedDays.length === 0 || !endDate || endDate < date || endDate > maxEndDate)) ||
                                (isRecurring && !!preview && preview.every(p => p.skipReason))
                            }
                            className="w-full md:w-auto md:min-w-[200px] px-6 py-3 bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white rounded-xl font-bold shadow-lg shadow-blue-600/20 transition-all transform active:scale-95"
                        >
                            {isPending
                                ? (isRecurring && !preview ? "Loading preview..." : "Saving...")
                                : sessionToEdit
                                    ? "Update Session"
                                    : isRecurring
                                        ? (preview ? `Confirm & Schedule (${preview.filter(p => !p.skipReason).length})` : "Preview Sessions")
                                        : "Schedule Session"}
                        </button>
                    </div>
                </form>
            </div>

            <ConfirmModal
                isOpen={isRescheduleConfirmOpen}
                onClose={() => setIsRescheduleConfirmOpen(false)}
                onConfirm={save}
                title="Reschedule session?"
                description={rescheduleDescription}
                confirmLabel="Reschedule"
                isPending={isPending}
            />
        </div>
    );
}
