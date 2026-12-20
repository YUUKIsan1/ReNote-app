import { json } from "./http.ts";
import type { Env } from "./types.ts";

// Cloudflare Workers Rate Limiting binding. Declared in types.ts so the runtime
// Env and the local stub in tests share one shape.
export const RATE_LIMIT_RETRY_AFTER_SECONDS = "60";

export function rateLimitedResponse(): Response {
  return json(
    { error: { code: "rate_limited", message: "リクエストが多すぎます。しばらくしてからお試しください" } },
    429,
    { "retry-after": RATE_LIMIT_RETRY_AFTER_SECONDS },
  );
}

// Observed by Workers Logs as `[rate_limit] exceeded` entries — the subject /
// anonymous_id inside the key is never logged, only the route class.
export function logRateLimited(routeClass: string): void {
  console.warn("[rate_limit] exceeded", { route_class: routeClass });
}

// Returns the 429 response when the key is over budget, or null when the
// request may proceed. Missing bindings fail open so dev/test environments
// without the configured binding keep working.
export async function limitRequest(
  binding: Env["RATE_LIMIT_API"],
  key: string,
  routeClass: string,
): Promise<Response | null> {
  if (!binding) return null;
  const { success } = await binding.limit({ key });
  if (success) return null;
  logRateLimited(routeClass);
  return rateLimitedResponse();
}

// Route classes share one API binding: separate keys split each subject's
// quota between reads and writes so one kind of spam cannot starve the other.
export function apiRouteClass(method: string): "read" | "write" {
  return method === "GET" || method === "HEAD" ? "read" : "write";
}
