const ACTIONS = [
  "authorization_started", "consent_prepared", "consent_approved", "consent_denied",
  "connection_created", "authorization_code_exchanged", "refresh_exchanged",
  "refresh_reuse_revoked", "refresh_reuse_pending", "refresh_binding_missing",
] as const;
type Action = (typeof ACTIONS)[number];
const TRACE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const AGENT_HINTS = ["ios", "android", "other_browser", "other", "missing"] as const;
const FETCH_HINTS = ["cors", "same-origin", "navigate", "no-cors", "other", "missing"] as const;

/** Spoofable diagnostic categories, never evidence of identity or human approval. */
export function readBotOAuthClientHints(headers: Pick<Headers, "get">) {
  try {
    const agent = headers.get("user-agent")?.slice(0, 512) ?? "";
    const mode = headers.get("sec-fetch-mode")?.slice(0, 64) ?? "";
    return {
      agent_hint: !agent ? "missing" : /\b(iPhone|iPad|iPod)\b/i.test(agent) ? "ios"
        : /\bAndroid\b/i.test(agent) ? "android"
        : /\bMozilla\//i.test(agent) ? "other_browser" : "other",
      fetch_hint: !mode ? "missing" : FETCH_HINTS.slice(0, 4).includes(mode as typeof FETCH_HINTS[number]) ? mode : "other",
    };
  } catch {
    return { agent_hint: "missing", fetch_hint: "missing" };
  }
}

function safeClientHints(input: unknown) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return {};
  const hints = input as { agent_hint?: unknown; fetch_hint?: unknown };
  return {
    agent_hint: AGENT_HINTS.includes(hints.agent_hint as typeof AGENT_HINTS[number]) ? hints.agent_hint : "other",
    fetch_hint: FETCH_HINTS.includes(hints.fetch_hint as typeof FETCH_HINTS[number]) ? hints.fetch_hint : "other",
  };
}

/** No request, response body, error, credential or account data belongs here. */
export function logBotOAuthEvent(action: Action, status: number, requestId?: unknown, clientHints?: unknown): void {
  if (!ACTIONS.includes(action) || !Number.isInteger(status) || status < 200 || status >= 600) return;
  try {
    if (action === "refresh_reuse_revoked" || action === "refresh_reuse_pending" || action === "refresh_binding_missing") {
      console.info(JSON.stringify({event: "bot.oauth", action, target_type: "bot_connection",
        result: status < 400 ? "success" : status < 500 ? "rejected" : "unavailable"}));
      return;
    }
    console.info(JSON.stringify({
      event: "bot.oauth", action,
      target_type: action.endsWith("_exchanged") ? "bot_token" : "bot_connection",
      result: status < 400 ? "success" : status < 500 ? "rejected" : "unavailable",
      request_id: typeof requestId === "string" && TRACE.test(requestId)
        ? requestId : crypto.randomUUID(),
      ...safeClientHints(clientHints),
    }));
  } catch { /* Diagnostic delivery must not alter authorization or its outcome. */ }
}
