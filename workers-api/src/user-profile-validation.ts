export function normalizeUsername(value: unknown) {
  return String(value ?? "").toLowerCase().replace(/[^a-z0-9_]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 32);
}

export function castBoolean(value: unknown) {
  if (value == null || value === false || value === 0) return false;
  if (typeof value !== "string") return true;
  return !["", "0", "f", "false", "off", "no", "n"].includes(value.trim().toLowerCase());
}

export function isPublicUrl(value: unknown) {
  if (value == null || String(value) === "") return true;
  try {
    const url = new URL(String(value));
    return ["http:", "https:"].includes(url.protocol) && Boolean(url.hostname);
  } catch { return false; }
}
