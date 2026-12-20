export interface Cursor { timestamp: string; id: string }

export function encodeCursor(timestamp: unknown, id: string): string {
  const raw = String(timestamp);
  const value = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(raw)
    ? raw
    : (timestamp instanceof Date ? timestamp : new Date(raw)).toISOString().replace("Z", "000Z");
  return btoa(JSON.stringify([value, id])).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function decodeCursor(value: string): Cursor | undefined {
  try {
    const padded = value.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(value.length / 4) * 4, "=");
    const parsed: unknown = JSON.parse(atob(padded));
    if (!Array.isArray(parsed) || parsed.length !== 2 || typeof parsed[0] !== "string"
      || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(parsed[0])
      || Number.isNaN(Date.parse(parsed[0])) || !/^\d+$/.test(String(parsed[1])) || BigInt(String(parsed[1])) <= 0n) return undefined;
    return { timestamp: String(parsed[0]), id: String(parsed[1]) };
  } catch { return undefined; }
}
