// Mirrors workers-api normalizeUsername; keeps the suggestion valid so the
// field can stay in sync with the display name until the user edits it.
export function suggestedUsername(displayName: string): string {
  const base = displayName
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 32)
  return base.length >= 3 ? base : ""
}
