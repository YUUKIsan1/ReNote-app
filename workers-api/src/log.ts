// Error fields that are safe to persist in production logs. Database and
// upstream errors can carry user data (row values in `detail`, provider
// response bodies, messages with emails/tokens), so only allowlisted,
// schema-level fields are emitted — never error.message/detail/body.
const SAFE_FIELDS = ["name", "code", "constraint", "table", "routine"] as const;

export function logUnhandledError(context: string, error: unknown): void {
  const details: Record<string, string> = {};
  if (error && typeof error === "object") {
    const record = error as Record<string, unknown>;
    for (const field of SAFE_FIELDS) {
      const value = record[field];
      if (typeof value === "string" && value !== "") details[field] = value;
    }
  }
  console.error(`[${context}] unhandled error`, details);
}

export function logUpstreamError(context: string, status: number): void {
  console.error(`[${context}] upstream request failed`, { status });
}
