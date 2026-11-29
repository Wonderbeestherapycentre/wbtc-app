"use client";
import Select from "@/components/ui/Select";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { createSessionNote, updateSessionNote } from "@/lib/actions";
import { Plus, Trash2, Baby } from "lucide-react";
import { PROMPT_OPTIONS } from "@/lib/constants";
import { SessionNoteSchema } from "@/lib/validations/session-note";
import { getTodayIST } from "@/lib/utils/timezone";
import SearchableDropdown from "../ui/SearchableDropdown";
import { parseSpecializations } from "@/lib/specialization";

interface SessionNoteFormProps {
    mode: "create" | "edit";
    note?: any;
    childrenList: { id: string; name: string; caseNumber?: string; assignedTherapies: string[] }[];
    therapies: { id: string; name: string }[];
    goals: any[];
    therapistSpecialization?: string | null;
}

const toDateInputValue = (value: any): string => {
    if (!value) return "";
    const str = String(value);
    // Handles both "2026-09-08" and ISO "2026-09-08T00:00:00.000Z"
    return str.length >= 10 ? str.slice(0, 10) : str;
};

export default function SessionNoteForm({
    mode,
    note,
    childrenList,
    therapies,
    goals,
    therapistSpecialization,
}: SessionNoteFormProps) {
    const router = useRouter();
    const isEdit = mode === "edit";
    const [isPending, startTransition] = useTransition();

    // Form state
    const [selectedChildId, setSelectedChildId] = useState<string>(
        isEdit ? note?.childId ?? "" : ""
    );
    const specializationIds = parseSpecializations(therapistSpecialization);

    // Create: therapies the therapist specializes in that the child is assigned to.
    // If none overlap, fall back to all of the therapist's specializations.
    const therapyChoicesFor = (childId: string) => {
        const own = therapies.filter((t) => specializationIds.includes(t.id));
        if (!childId) return own;
        const assigned = childrenList.find((c) => c.id === childId)?.assignedTherapies ?? [];
        const matching = own.filter((t) => assigned.includes(t.id));
        return matching.length > 0 ? matching : own;
    };

    const [selectedTherapyId, setSelectedTherapyId] = useState<string>(() => {
        if (isEdit) return note?.therapyId ?? "";
        const initial = therapyChoicesFor("");
        return initial.length === 1 ? initial[0].id : "";
    });

    const therapyChoices = isEdit
        ? therapies.filter((t) => t.id === selectedTherapyId)
        : therapyChoicesFor(selectedChildId);
    const canPickTherapy = !isEdit && therapyChoices.length > 1;

    const changeTherapy = (therapyId: string) => {
        if (therapyId === selectedTherapyId) return;
        setSelectedTherapyId(therapyId);
        // Objectives belong to goals of the previous therapy.
        setSelectedObjectives({});
        if (errors.therapyId) {
            setErrors((prev) => {
                const { therapyId: _, ...rest } = prev;
                return rest;
            });
        }
    };
    const [date, setDate] = useState<string>(
        isEdit ? toDateInputValue(note?.date) : getTodayIST()
    );
    const [selectedObjectives, setSelectedObjectives] = useState<Record<string, string[]>>(() => {
        if (!isEdit) return {};
        try {
            const objData = JSON.parse(note?.goalsAddressed || "{}");
            return typeof objData === "object" && !Array.isArray(objData) ? objData : {};
        } catch (e) {
            return {};
        }
    });
    const [activities, setActivities] = useState<{ description: string; prompt: string }[]>(() => {
        if (!isEdit) return [{ description: "", prompt: "" }];
        try {
            const acts = JSON.parse(note?.activities || "[]");
            return Array.isArray(acts) && acts.length > 0 ? acts : [{ description: "", prompt: "" }];
        } catch (e) {
            return [{ description: "", prompt: "" }];
        }
    });
    const [littleWins, setLittleWins] = useState<string>(isEdit ? note?.littleWins ?? "" : "");
    const [errors, setErrors] = useState<Record<string, string>>({});

    const childOptions = childrenList.map((c) => ({ value: c.id, label: c.name }));

    // Filter goals based on selected child and therapy
    const availableGoals = goals.filter(
        (goal) => goal.childId === selectedChildId && goal.therapyId === selectedTherapyId
    );

    const handleActivityChange = (index: number, field: "description" | "prompt", value: string) => {
        const newActivities = [...activities];
        newActivities[index][field] = value;
        setActivities(newActivities);
        if (errors[`activities.${index}.${field}`]) {
            setErrors((prev) => {
                const newErrs = { ...prev };
                delete newErrs[`activities.${index}.${field}`];
                return newErrs;
            });
        }
    };

    const addActivity = () => {
        setActivities([...activities, { description: "", prompt: "" }]);
    };

    const removeActivity = (index: number) => {
        if (activities.length === 1) return;
        setActivities(activities.filter((_, i) => i !== index));
    };

    const toggleObjective = (goalId: string, objective: string) => {
        setSelectedObjectives((prev) => {
            const currentObjectives = prev[goalId] || [];
            const isSelected = currentObjectives.includes(objective);

            if (isSelected) {
                const newObjectives = currentObjectives.filter((obj) => obj !== objective);
                if (newObjectives.length === 0) {
                    const { [goalId]: _, ...rest } = prev;
                    return rest;
                }
                return { ...prev, [goalId]: newObjectives };
            }
            return { ...prev, [goalId]: [...currentObjectives, objective] };
        });
    };

    const handleCancel = () => {
        router.push("/session-notes");
    };

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        setErrors({});

        const validActivities = activities.filter(
            (a) => a.description.trim() !== "" || a.prompt !== ""
        );

        const validationResult = SessionNoteSchema.safeParse({
            childId: selectedChildId,
            therapyId: selectedTherapyId,
            date: date,
            goalsAddressed: JSON.stringify(selectedObjectives),
            activities: JSON.stringify(validActivities),
            littleWins: littleWins,
        });

        if (!validationResult.success) {
            const fieldErrors: Record<string, string> = {};
            validationResult.error.issues.forEach((issue) => {
                const path = issue.path.join(".");
                fieldErrors[path] = issue.message;
            });
            setErrors(fieldErrors);
            toast.error(validationResult.error.issues[0].message);
            return;
        }

        const formData = new FormData();
        formData.append("childId", selectedChildId);
        formData.append("therapyId", selectedTherapyId);
        formData.append("date", date);
        formData.append("goalsAddressed", JSON.stringify(selectedObjectives));
        formData.append("activities", JSON.stringify(validActivities));
        formData.append("littleWins", littleWins);

        if (isEdit) {
            formData.append("id", note.id);
        }

        startTransition(async () => {
            const result = isEdit
                ? await updateSessionNote(formData)
                : await createSessionNote(formData);

            if (result.message.includes("success")) {
                toast.success(result.message);
                router.push("/session-notes");
                router.refresh();
            } else if ((result as any).errors) {
                const fieldErrors = (result as any).errors;
                setErrors(fieldErrors);
                toast.error(String(Object.values(fieldErrors)[0]));
            } else {
                toast.error(result.message);
            }
        });
    };

    return (
        <div className="w-full bg-white dark:bg-neutral-900 rounded-2xl shadow-sm border border-gray-100 dark:border-neutral-800">
            <form onSubmit={handleSubmit} className="p-4 md:p-6 space-y-5">
                {/* Basic Info */}
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                    <div className="space-y-2">
                        <label className="text-sm font-medium text-gray-700 dark:text-gray-300">Child</label>
                        <SearchableDropdown
                            options={childOptions}
                            value={selectedChildId}
                            onChange={(val) => {
                                setSelectedChildId(val);
                                if (!isEdit) {
                                    const choices = therapyChoicesFor(val);
                                    if (!choices.some((t) => t.id === selectedTherapyId)) {
                                        changeTherapy(choices.length === 1 ? choices[0].id : "");
                                    }
                                }
                                if (errors.childId) {
                                    setErrors((prev) => {
                                        const { childId, ...rest } = prev;
                                        return rest;
                                    });
                                }
                            }}
                            disabled={isEdit}
                            required={true}
                            error={errors.childId}
                            placeholder="Select Child"
                            icon={<Baby className="w-4 h-4" />}
                        />
                    </div>

                    <div className="space-y-2">
                        <label className="text-sm font-medium text-gray-700 dark:text-gray-300">Therapy</label>
                        <Select
                            required
                            value={selectedTherapyId}
                            onChange={(e) => changeTherapy(e.target.value)}
                            disabled={!canPickTherapy}
                            className={`w-full px-4 py-2 border ${errors.therapyId ? "border-red-500" : "border-gray-200 dark:border-neutral-700"} rounded-xl focus:ring-2 focus:ring-blue-500 focus:outline-none transition-all ${canPickTherapy ? "bg-white dark:bg-neutral-800" : "bg-gray-100 dark:bg-neutral-800 opacity-60 cursor-not-allowed"}`}
                        >
                            <option value="">Select Therapy</option>
                            {therapyChoices.map((t) => (
                                <option key={t.id} value={t.id}>
                                    {t.name}
                                </option>
                            ))}
                        </Select>
                        {errors.therapyId ? (
                            <p className="mt-1 text-xs text-red-500">{errors.therapyId}</p>
                        ) : (
                            <p className="text-xs text-gray-500 dark:text-gray-400">
                                {isEdit
                                    ? "Therapy can't be changed when editing"
                                    : canPickTherapy
                                        ? "Choose one of your specializations"
                                        : "Auto-selected from your specialization"}
                            </p>
                        )}
                    </div>
                    <div className="space-y-2">
                        <label className="text-sm font-medium text-gray-700 dark:text-gray-300">Date</label>
                        <input
                            type="date"
                            required
                            value={date}
                            max={getTodayIST()}
                            onChange={(e) => {
                                setDate(e.target.value);
                                if (errors.date) {
                                    setErrors((prev) => {
                                        const { date, ...rest } = prev;
                                        return rest;
                                    });
                                }
                            }}
                            className={`w-full px-4 py-2 bg-white dark:bg-neutral-800 border ${errors.date ? "border-red-500" : "border-gray-200 dark:border-neutral-700"} rounded-xl focus:ring-2 focus:ring-blue-500 focus:outline-none transition-all`}
                        />
                        {errors.date && <p className="mt-1 text-xs text-red-500">{errors.date}</p>}
                    </div>
                </div>

                {/* Goals */}
                {selectedChildId && selectedTherapyId && availableGoals.length > 0 && (
                    <div className="space-y-3">
                        <label className="text-sm font-medium text-gray-700 dark:text-gray-300">Today Goals</label>
                        <div className="max-h-60 overflow-y-auto border border-gray-200 dark:border-neutral-700 rounded-xl p-3 space-y-3">
                            {availableGoals.map((goal) => {
                                let objectives: any[] = [];
                                try {
                                    objectives = JSON.parse(goal.objectives || "[]");
                                } catch (e) {
                                    objectives = [];
                                }

                                if (!Array.isArray(objectives) || objectives.length === 0) return null;

                                const selectedForThisGoal = selectedObjectives[goal.id] || [];

                                return (
                                    <div
                                        key={goal.id}
                                        className="border-b border-gray-100 dark:border-neutral-800 pb-3 last:border-b-0 last:pb-0"
                                    >
                                                        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-1.5">
                                            {objectives.map((objective, idx) => (
                                                <label
                                                    key={idx}
                                                    className="flex items-start gap-2 cursor-pointer hover:bg-gray-50 dark:hover:bg-neutral-800 p-2 rounded-lg transition-colors"
                                                >
                                                    <input
                                                        type="checkbox"
                                                        checked={selectedForThisGoal.includes(objective)}
                                                        onChange={() => toggleObjective(goal.id, objective)}
                                                        className="mt-0.5 w-4 h-4 text-blue-600 rounded focus:ring-2 focus:ring-blue-500"
                                                    />
                                                    <span className="text-sm text-gray-700 dark:text-gray-200">{objective}</span>
                                                </label>
                                            ))}
                                        </div>
                                    </div>
                                );
                            })}
                        </div>
                    </div>
                )}

                {/* Activities */}
                <div className="space-y-3">
                    <div className="flex justify-between items-center">
                        <label className="text-sm font-medium text-gray-700 dark:text-gray-300">Activities</label>
                        <button
                            type="button"
                            onClick={addActivity}
                            className="text-xs font-semibold text-blue-600 dark:text-blue-400 hover:text-blue-700 flex items-center gap-1"
                        >
                            <Plus className="w-3 h-3" /> Add Activity
                        </button>
                    </div>
                    <div className="space-y-3">
                        {activities.map((activity, index) => (
                            <div
                                key={index}
                                className="flex gap-2 items-start animate-in slide-in-from-left-2 duration-200"
                            >
                                <div className="px-2 py-2 text-xs font-medium text-gray-400">{index + 1}.</div>
                                <div className="flex-1 min-w-0 grid grid-cols-1 md:grid-cols-2 gap-2 items-start">
                                    <div>
                                    <input
                                        type="text"
                                        value={activity.description}
                                        onChange={(e) => handleActivityChange(index, "description", e.target.value)}
                                        placeholder="Activity description..."
                                        className={`w-full px-3 py-2 bg-white dark:bg-neutral-800 border ${errors[`activities.${index}.description`] ? "border-red-500" : "border-gray-200 dark:border-neutral-700"} rounded-lg focus:ring-2 focus:ring-blue-500 focus:outline-none transition-all text-sm`}
                                    />
                                    {errors[`activities.${index}.description`] && (
                                        <p className="mt-1 text-[10px] text-red-500 px-1">
                                            {errors[`activities.${index}.description`]}
                                        </p>
                                    )}
                                    </div>
                                    <div className="space-y-1">
                                        <Select
                                            value={activity.prompt}
                                            onChange={(e) => handleActivityChange(index, "prompt", e.target.value)}
                                            className={`w-full px-3 py-2 bg-white dark:bg-neutral-800 border ${errors[`activities.${index}.prompt`] ? "border-red-500" : "border-gray-200 dark:border-neutral-700"} rounded-lg focus:ring-2 focus:ring-blue-500 focus:outline-none transition-all text-sm`}
                                        >
                                            <option value="">Select Prompt</option>
                                            {PROMPT_OPTIONS.map((opt) => (
                                                <option key={opt.key} value={opt.key}>
                                                    {opt.value}
                                                </option>
                                            ))}
                                        </Select>
                                        {errors[`activities.${index}.prompt`] && (
                                            <p className="mt-1 text-[10px] text-red-500 px-1">
                                                {errors[`activities.${index}.prompt`]}
                                            </p>
                                        )}
                                        {activity.prompt &&
                                            (() => {
                                                const option = PROMPT_OPTIONS.find((opt) => opt.key === activity.prompt);
                                                return option?.desc ? (
                                                    <p className="text-[10px] text-gray-500 dark:text-gray-400 px-1 leading-tight">
                                                        {option.desc}
                                                    </p>
                                                ) : null;
                                            })()}
                                    </div>
                                </div>
                                {activities.length > 1 && (
                                    <button
                                        type="button"
                                        onClick={() => removeActivity(index)}
                                        className="p-2 text-gray-400 hover:text-red-500 transition-colors mt-1"
                                        title="Remove"
                                    >
                                        <Trash2 className="w-4 h-4" />
                                    </button>
                                )}
                            </div>
                        ))}
                    </div>
                </div>

                {/* Little Wins */}
                <div className="space-y-2">
                    <label className="text-sm font-medium text-gray-700 dark:text-gray-300">Little Wins Today</label>
                    <textarea
                        value={littleWins}
                        onChange={(e) => setLittleWins(e.target.value)}
                        placeholder="Small achievements to celebrate..."
                        rows={3}
                        className="w-full px-4 py-2 bg-white dark:bg-neutral-800 border border-gray-200 dark:border-neutral-700 rounded-xl focus:ring-2 focus:ring-blue-500 focus:outline-none transition-all resize-none"
                    />
                </div>

                <div className="flex justify-end gap-3 pt-4 border-t border-gray-100 dark:border-neutral-800">
                    <button
                        type="button"
                        onClick={handleCancel}
                        className="flex-1 md:flex-none md:min-w-[140px] px-4 py-2 bg-gray-100 dark:bg-neutral-800 md:bg-transparent text-gray-700 dark:text-gray-300 font-medium hover:bg-gray-100 dark:hover:bg-neutral-800 rounded-xl transition-colors"
                    >
                        Cancel
                    </button>
                    <button
                        type="submit"
                        disabled={isPending}
                        className="flex-1 md:flex-none md:min-w-[160px] px-6 py-2 bg-blue-600 hover:bg-blue-700 text-white font-bold rounded-xl shadow-lg shadow-blue-600/20 transition-all disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2"
                    >
                        {isPending ? "Saving..." : isEdit ? "Update Note" : "Create Note"}
                    </button>
                </div>
            </form>
        </div>
    );
}
