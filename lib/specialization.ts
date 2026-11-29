/**
 * A therapist's specialization is stored in users.specialization (text) as either:
 *   - a single therapy id            "uuid"              (one therapy)
 *   - a JSON array of therapy ids    '["uuid","uuid"]'   (several therapies)
 * Always read it through these helpers so both formats work everywhere.
 */

/** Therapy ids from a stored specialization value (empty when not set). */
export function parseSpecializations(spec: string | null | undefined): string[] {
    if (!spec) return [];
    const trimmed = spec.trim();
    if (!trimmed) return [];
    if (trimmed.startsWith("[")) {
        try {
            const parsed = JSON.parse(trimmed);
            if (Array.isArray(parsed)) {
                return [...new Set(parsed.map(String).map((s) => s.trim()).filter(Boolean))];
            }
        } catch {
            // fall through: treat as a plain value
        }
    }
    return [trimmed];
}

/** Value to store: null for none, the plain id for one, a JSON array for several. */
export function serializeSpecializations(ids: string[]): string | null {
    const clean = [...new Set(ids.map((s) => s.trim()).filter(Boolean))];
    if (clean.length === 0) return null;
    if (clean.length === 1) return clean[0];
    return JSON.stringify(clean);
}

export function hasSpecialization(spec: string | null | undefined, therapyId: string): boolean {
    return parseSpecializations(spec).includes(therapyId);
}

/** Human-readable names ("Speech, OT"); unknown ids are shown as-is. */
export function specializationNames(
    spec: string | null | undefined,
    therapies: { id: string; name: string }[],
): string {
    return parseSpecializations(spec)
        .map((id) => therapies.find((t) => t.id === id)?.name ?? id)
        .join(", ");
}
