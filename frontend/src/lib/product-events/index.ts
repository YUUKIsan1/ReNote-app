import { resolveConfiguredApiBaseUrl } from "@/lib/api/api-routing"
import { peekBrowserSession, peekBrowserSessionUserId } from "@/lib/api/client"
import { createSupabaseBrowserClient } from "@/lib/supabase/client"
import { withTimeout } from "@/lib/async/with-timeout"
import { markRevisitSent, shouldSendRevisit } from "@/lib/product-events/marks"
import { sanitizeEventProperties } from "@/lib/product-events/contract"
import { TelemetryQueue, type TelemetryQueueItem } from "@/lib/product-events/queue"
import {
  runFlushPass,
  type DeliveryHooks,
  type SendOutcome,
} from "@/lib/product-events/delivery"

const EVENTS_PATH = "/api/v1/events"
const FLUSH_DELAY_MS = 3_000
const SESSION_READ_TIMEOUT_MS = 1_500
const ANONYMOUS_ID_STORAGE_KEY = "renote.anonymous_id"
const REVISIT_STORAGE_KEY = "renote.project_revisited"

const queue = new TelemetryQueue()
// mark_keys with an event queued or in-flight — suppresses duplicate emits
// before the server has confirmed delivery and the persisted mark is written.
const pendingMarkKeys = new Set<string>()
let flushScheduled = false
let lifecycleBound = false
let anonymousId: string | null | undefined

function newUuid(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID()
  }
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = Math.floor(Math.random() * 16)
    return (c === "x" ? r : (r & 0x3) | 0x8).toString(16)
  })
}

function readAnonymousId(): string | null {
  if (anonymousId !== undefined) return anonymousId
  try {
    const stored = window.localStorage.getItem(ANONYMOUS_ID_STORAGE_KEY)
    if (stored && /^[0-9a-f-]{36}$/i.test(stored)) {
      anonymousId = stored
    } else {
      anonymousId = newUuid()
      window.localStorage.setItem(ANONYMOUS_ID_STORAGE_KEY, anonymousId)
    }
  } catch {
    anonymousId = null
  }
  return anonymousId
}

function readRevisitMarks(): Record<string, string> {
  const raw = window.localStorage.getItem(REVISIT_STORAGE_KEY)
  const parsed: unknown = raw ? JSON.parse(raw) : {}
  return parsed && typeof parsed === "object" && !Array.isArray(parsed)
    ? (parsed as Record<string, string>)
    : {}
}

function bindLifecycleFlush() {
  if (lifecycleBound) return
  lifecycleBound = true
  // Lifecycle flushes expedite first-send items past their debounce so a
  // hidden or dying page still delivers them.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") void flushQueue(true)
  })
  window.addEventListener("pagehide", () => {
    void flushQueue(true)
  })
}

function scheduleFlush(delayMs: number) {
  if (flushScheduled) return
  flushScheduled = true
  window.setTimeout(() => {
    flushScheduled = false
    void flushQueue()
  }, delayMs)
}

// Single scheduler driven by each item's eligibility time — drains a backlog
// larger than one batch and honors retry backoff without overlapping timers.
function scheduleNextFlush() {
  const wakeAt = queue.nextWakeAt()
  if (wakeAt == null) return
  scheduleFlush(Math.max(0, wakeAt - Date.now()))
}

export function trackProductEvent(
  event: string,
  properties: Record<string, string> = {},
  markKey: string | null = null,
) {
  if (typeof window === "undefined") return
  const sanitized = sanitizeEventProperties(event, properties)
  if (sanitized === null) return
  const { evicted, batchReady } = queue.enqueue({
    event,
    occurred_at: new Date().toISOString(),
    surface: "web",
    account_id: peekBrowserSessionUserId(),
    mark_key: markKey,
    attempts: 0,
    next_attempt_at: Date.now() + FLUSH_DELAY_MS,
    properties: sanitized,
  })
  settleDropped(evicted)
  bindLifecycleFlush()
  if (batchReady) {
    void flushQueue()
    return
  }
  scheduleNextFlush()
}

async function postEvents(
  items: TelemetryQueueItem[],
  accessToken: string | null,
): Promise<SendOutcome> {
  const url = `${resolveConfiguredApiBaseUrl(EVENTS_PATH, { method: "POST" })}${EVENTS_PATH}`
  const body = JSON.stringify({
    anonymous_id: readAnonymousId(),
    events: items.map(({ event, occurred_at, surface, properties }) => ({
      event,
      occurred_at,
      surface,
      properties,
    })),
  })
  const headers = new Headers({ "Content-Type": "application/json" })
  if (accessToken) headers.set("Authorization", `Bearer ${accessToken}`)
  try {
    const response = await fetch(url, {
      method: "POST",
      headers,
      body,
      keepalive: true,
      cache: "no-store",
    })
    return response.ok ? "accepted" : "retry"
  } catch {
    // sendBeacon cannot carry Authorization and fire-and-forget gives no
    // delivery confirmation, so accepted marks are not written for it.
    const beaconed =
      typeof navigator !== "undefined" &&
      navigator.sendBeacon(url, new Blob([body], { type: "application/json" }))
    return beaconed ? "unconfirmed" : "retry"
  }
}

function settleAccepted(items: TelemetryQueueItem[]) {
  for (const item of items) {
    if (!item.mark_key) continue
    pendingMarkKeys.delete(item.mark_key)
    try {
      const marks = markRevisitSent(
        readRevisitMarks(),
        item.mark_key,
        new Date(item.occurred_at),
      )
      window.localStorage.setItem(REVISIT_STORAGE_KEY, JSON.stringify(marks))
    } catch {
      // Storage unavailable — the event was still delivered.
    }
  }
}

function settleDropped(items: TelemetryQueueItem[]) {
  for (const item of items) {
    if (item.mark_key) pendingMarkKeys.delete(item.mark_key)
  }
}

const hooks: DeliveryHooks = {
  readSession: async () => {
    try {
      const { data } = await withTimeout(
        createSupabaseBrowserClient().auth.getSession(),
        SESSION_READ_TIMEOUT_MS,
      )
      return {
        userId: data.session?.user.id ?? null,
        accessToken: data.session?.access_token ?? null,
      }
    } catch {
      // Anonymous send is still accepted via anonymous_id.
      return { userId: null, accessToken: null }
    }
  },
  postItems: postEvents,
  settleAccepted,
  settleDropped,
}

async function flushQueue(lifecycle = false) {
  await runFlushPass(queue, hooks, () => Date.now(), {
    includeUnsent: lifecycle,
    // On unload keep sending until only backoff-waiting items remain, and
    // attribute by the cached session snapshot so the first request leaves
    // without awaiting an async session read.
    drain: lifecycle,
    session: lifecycle ? peekBrowserSession() : undefined,
  })
  scheduleNextFlush()
}

export function trackProjectRevisited(projectId: string) {
  if (typeof window === "undefined" || !/^\d+$/.test(projectId)) return
  const accountKey = peekBrowserSessionUserId() ?? readAnonymousId() ?? "anonymous"
  const markKey = `${accountKey}:${projectId}`
  if (pendingMarkKeys.has(markKey)) return
  try {
    if (!shouldSendRevisit(readRevisitMarks(), markKey, new Date())) return
  } catch {
    // Storage unavailable (private mode etc.) — send anyway; dedup is a
    // query-side concern.
  }
  pendingMarkKeys.add(markKey)
  trackProductEvent("project_revisited", { project_id: projectId }, markKey)
}
