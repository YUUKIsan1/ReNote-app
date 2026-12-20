// Mirrors workers-api/src/events.ts — the server enforces the same allowlist
// and per-key value contract; validating here keeps content-shaped values out
// of the queue before they ever leave the browser.
const EVENT_PROPERTY_KEYS: Record<string, readonly string[]> = {
  user_registered: ["source"],
  project_created: ["project_id"],
  next_action_set: ["project_id", "task_id"],
  project_revisited: ["project_id"],
  task_completed: ["project_id", "task_id"],
  document_saved: ["project_id", "document_id", "save_kind"],
  memo_captured: ["memo_id"],
  memo_connected: ["memo_id", "task_id", "project_id"],
  resume_card_viewed: ["project_id", "card_id"],
  resume_started: ["project_id", "card_id"],
  resume_brief_shown: ["brief_id"],
  resume_brief_accepted: ["brief_id"],
  resume_brief_edited: ["brief_id"],
  resume_brief_dismissed: ["brief_id"],
  plan_limit_viewed: ["source"],
  checkout_started: ["plan"],
  subscription_started: ["plan"],
  subscription_cancelled: ["plan"],
}

const ID_VALUE_PATTERN = /^\d{1,19}$/
const CARD_ID_PATTERN =
  /^\d{1,19}:(scheduled_task|in_progress_task|last_opened|suggested_memos|remaining)$/
const ENUM_PROPERTY_VALUES: Record<string, Record<string, readonly string[]>> = {
  user_registered: { source: ["web", "ios", "google", "email"] },
  document_saved: { save_kind: ["content", "metadata"] },
  plan_limit_viewed: { source: ["settings", "home", "task_limit", "banner"] },
  checkout_started: { plan: ["free", "pro"] },
  subscription_started: { plan: ["free", "pro"] },
  subscription_cancelled: { plan: ["free", "pro"] },
}

function propertyValueAllowed(event: string, key: string, value: string): boolean {
  const enumValues = ENUM_PROPERTY_VALUES[event]?.[key]
  if (enumValues) return enumValues.includes(value)
  if (key === "card_id") return CARD_ID_PATTERN.test(value)
  return ID_VALUE_PATTERN.test(value)
}

// Returns null for events outside the catalog; otherwise the allowlisted
// properties whose values satisfy the per-key contract.
export function sanitizeEventProperties(
  event: string,
  raw: Record<string, string>,
): Record<string, string> | null {
  const allowed = EVENT_PROPERTY_KEYS[event]
  if (!allowed) return null
  const out: Record<string, string> = {}
  for (const key of allowed) {
    const value = raw[key]
    if (value == null) continue
    if (!propertyValueAllowed(event, key, value)) continue
    out[key] = value
  }
  return out
}
