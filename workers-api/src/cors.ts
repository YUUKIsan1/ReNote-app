import type { Env } from "./types.ts";

const ALLOWED_METHODS = "GET, POST, PUT, PATCH, DELETE, OPTIONS, HEAD";
const ALLOWED_HEADERS = "Authorization, Content-Type, Idempotency-Key";
// Retry-After and Idempotent-Replayed are not CORS-safelisted response
// headers, so they must be exposed explicitly or browser clients on another
// origin cannot read them off a 429 / a replayed create.
const EXPOSED_HEADERS = "X-ReNote-Runtime, Retry-After, Idempotent-Replayed";

function allowedOrigins(env: Env): Set<string> {
  return new Set(
    (env.FRONTEND_URLS ?? "http://localhost:3000")
      .split(",")
      .map((origin) => origin.trim())
      .filter(Boolean),
  );
}

export function corsHeaders(request: Request, env: Env): HeadersInit | undefined {
  const origin = request.headers.get("origin");
  if (!origin || !allowedOrigins(env).has(origin)) return undefined;

  return {
    "access-control-allow-origin": origin,
    "access-control-allow-methods": ALLOWED_METHODS,
    "access-control-allow-headers": ALLOWED_HEADERS,
    "access-control-expose-headers": EXPOSED_HEADERS,
    "timing-allow-origin": origin,
    vary: "Origin",
  };
}

const SECURITY_HEADERS: Record<string, string> = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin",
  "x-frame-options": "DENY",
};

export function withCors(response: Response, request: Request, env: Env, durationMs = 0): Response {
  const headers = corsHeaders(request, env);
  const result = new Response(response.body, response);
  result.headers.set("x-renote-runtime", "workers");
  const duration = Number.isFinite(durationMs) ? Math.max(0, durationMs) : 0;
  result.headers.set("server-timing", `app;dur=${duration.toFixed(2)}`);
  for (const [key, value] of Object.entries(SECURITY_HEADERS)) {
    if (key === "referrer-policy" && result.headers.get(key) === "no-referrer") continue;
    result.headers.set(key, value);
  }
  if (headers) {
    for (const [key, value] of Object.entries(headers)) result.headers.set(key, value);
  }
  return result;
}
