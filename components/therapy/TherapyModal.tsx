"use client";
import Select from "@/components/ui/Select";

import { useState, useTransition, useEffect } from "react";
import { createTherapy, updateTherapy } from "@/lib/actions";
import { toast } from "sonner";
import { X, Save, AlertCircle } from "lucide-react";
import { createPortal } from "react-dom";

interface Therapy {
    id: string;
    name: string;
    description: string | null;
    chargePerSession: string | null;
    paymentType: "SESSION" | "MONTH";
    status: "ACTIVE" | "INACTIVE";
    defaultDurationMinutes: number;
}

interface TherapyModalProps {
    isOpen: boolean;
    onClose: () => void;
    therapy?: Therapy | null;
}

export default function TherapyModal({ isOpen, onClose, therapy }: TherapyModalProps) {
    const [mounted, setMounted] = useState(false);
    const [isPending, startTransition] = useTransition();

    // Form State
    const [name, setName] = useState("");
    const [description, setDescription] = useState("");
    const [price, setPrice] = useState("");
    const [paymentType, setPaymentType] = useState<"SESSION" | "MONTH">("SESSION");
    const [status, setStatus] = useState<"ACTIVE" | "INACTIVE">("ACTIVE");
    const [duration, setDuration] = useState("45");

    // Initialize/Reset form
    useEffect(() => {
        if (isOpen) {
            if (therapy) {
                setName(therapy.name);
                setDescription(therapy.description || "");
                setPrice(therapy.chargePerSession || "");
                setPaymentType(therapy.paymentType || "SESSION");
                setStatus(therapy.status);
                setDuration(therapy.defaultDurationMinutes.toString());
            } else {
                setName("");
                setDescription("");
                setPrice("");
                setPaymentType("SESSION");
                setStatus("ACTIVE");
                setDuration("45");
            }
        }
    }, [isOpen, therapy]);

    useEffect(() => {
        setMounted(true);
    }, []);

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();

        if (!name.trim()) {
            toast.error("Name is required");
            return;
        }

        const formData = new FormData();
        formData.append("name", name.trim());
        formData.append("description", description);
        formData.append("price", price);
        formData.append("paymentType", paymentType);
        formData.append("status", status);
        formData.append("defaultDurationMinutes", paymentType === "MONTH" ? "45" : duration);

        startTransition(async () => {
            let result;
            if (therapy) {
                result = await updateTherapy(therapy.id, formData);
            } else {
                result = await createTherapy(formData);
            }

            if (result.message.includes("created") || result.message.includes("updated")) {
                toast.success(result.message);
                onClose();
            } else {
                toast.error(result.message);
            }
        });
    };

    if (!mounted || !isOpen) return null;

    return createPortal(
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-md animate-in fade-in duration-200">
            <div className="bg-white dark:bg-neutral-900 rounded-2xl w-full max-w-lg shadow-2xl animate-in zoom-in-95 duration-200 border border-gray-100 dark:border-neutral-800 flex flex-col max-h-[90vh]">

                {/* Header */}
                <div className="flex items-center justify-between p-6 border-b border-gray-100 dark:border-neutral-800">
                    <div>
                        <h2 className="text-xl font-bold text-gray-900 dark:text-white">
                            {therapy ? "Edit Therapy" : "Add New Therapy"}
                        </h2>
                        <p className="text-sm text-gray-500 dark:text-gray-400 mt-1">
                            {therapy ? "Update service details" : "Create a new therapy service"}
                        </p>
                    </div>
                    <button
                        onClick={onClose}
                        className="p-2 text-gray-400 hover:text-gray-500 hover:bg-gray-100 dark:hover:bg-neutral-800 rounded-xl transition-colors"
                    >
                        <X className="w-5 h-5" />
                    </button>
                </div>

                {/* Form */}
                <form onSubmit={handleSubmit} className="p-6 overflow-y-auto">
                    <div className="space-y-4">

                        {/* Name Input */}
                        <div>
                            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                                Therapy Name
                            </label>
                            <input
                                type="text"
                                value={name}
                                onChange={(e) => setName(e.target.value)}
                                className="w-full px-4 py-2 bg-gray-50 dark:bg-neutral-800 border border-gray-200 dark:border-neutral-700 rounded-xl focus:ring-2 focus:ring-blue-500 focus:outline-none transition-all placeholder:text-gray-400 dark:placeholder:text-gray-500"
                                placeholder="e.g. Occupational Therapy"
                                required
                            />
                        </div>

                        {/* Description */}
                        <div>
                            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                                Description
                            </label>
                            <textarea
                                value={description}
                                onChange={(e) => setDescription(e.target.value)}
                                className="w-full px-4 py-2 bg-gray-50 dark:bg-neutral-800 border border-gray-200 dark:border-neutral-700 rounded-xl focus:ring-2 focus:ring-blue-500 focus:outline-none transition-all placeholder:text-gray-400 dark:placeholder:text-gray-500 min-h-[80px]"
                                placeholder="Brief description of the therapy..."
                            />
                        </div>

                        {/* Payment Type */}
                        <div>
                            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                                Payment Type
                            </label>
                            <Select
                                value={paymentType}
                                onChange={(e) => setPaymentType(e.target.value as "SESSION" | "MONTH")}
                                className="w-full px-4 py-2 bg-gray-50 dark:bg-neutral-800 border border-gray-200 dark:border-neutral-700 rounded-xl focus:ring-2 focus:ring-blue-500 focus:outline-none transition-all appearance-none"
                            >
                                <option value="SESSION">Session</option>
                                <option value="MONTH">Monthly</option>
                            </Select>
                        </div>

                        <div className={paymentType === "SESSION" ? "grid grid-cols-2 gap-4" : ""}>
                            <div>
                                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                                    Default Price (₹)
                                </label>
                                <input
                                    type="number"
                                    value={price}
                                    onChange={(e) => setPrice(e.target.value)}
                                    className="w-full px-4 py-2 bg-gray-50 dark:bg-neutral-800 border border-gray-200 dark:border-neutral-700 rounded-xl focus:ring-2 focus:ring-blue-500 focus:outline-none transition-all"
                                    placeholder="0.00"
                                    min="0"
                                    step="0.01"
                                />
                            </div>
                            {paymentType === "SESSION" && (
                                <div>
                                    <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                                        Duration (Minutes)
                                    </label>
                                    <input
                                        type="number"
                                        value={duration}
                                        onChange={(e) => setDuration(e.target.value)}
                                        className="w-full px-4 py-2 bg-gray-50 dark:bg-neutral-800 border border-gray-200 dark:border-neutral-700 rounded-xl focus:ring-2 focus:ring-blue-500 focus:outline-none transition-all"
                                        placeholder="45"
                                        min="5"
                                        step="5"
                                    />
                                </div>
                            )}
                        </div>

                        {/* Status Select */}
                        <div>
                            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                                Status
                            </label>
                            <div className="relative">
                                <Select
                                    value={status}
                                    onChange={(e) => setStatus(e.target.value as "ACTIVE" | "INACTIVE")}
                                    className="w-full px-4 py-2 bg-gray-50 dark:bg-neutral-800 border border-gray-200 dark:border-neutral-700 rounded-xl focus:ring-2 focus:ring-blue-500 focus:outline-none transition-all appearance-none"
                                >
                                    <option value="ACTIVE">Active</option>
                                    <option value="INACTIVE">Inactive</option>
                                </Select>
                            </div>
                        </div>

                    </div>

                    {/* Actions */}
                    <div className="flex items-center gap-3 mt-8">
                        <button
                            type="button"
                            onClick={onClose}
                            className="flex-1 px-4 py-2 text-sm font-semibold text-gray-700 dark:text-gray-300 bg-gray-100 dark:bg-neutral-800 hover:bg-gray-200 dark:hover:bg-neutral-700 rounded-xl transition-colors"
                        >
                            Cancel
                        </button>
                        <button
                            type="submit"
                            disabled={isPending}
                            className="flex-1 px-4 py-2 text-sm font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-xl shadow-lg shadow-blue-600/20 transition-all flex items-center justify-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed"
                        >
                            {isPending ? (
                                "Saving..."
                            ) : (
                                <>
                                    <Save className="w-4 h-4" />
                                    Save Therapy
                                </>
                            )}
                        </button>
                    </div>
                </form>
            </div>
        </div>,
        document.body
    );
}
