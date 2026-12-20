// Flush orchestration for product telemetry — I/O (fetch, session, marks) is
// injected so node --test can drive the delivery boundaries directly.

import {
  TelemetryQueue,
  splitBySessionAccount,
  type TelemetryQueueItem,
} from "./queue.ts"

export type SendOutcome = "accepted" | "retry" | "unconfirmed"

export interface SessionSnapshot {
  userId: string | null
  accessToken: string | null
}

export interface DeliveryHooks {
  readSession(): Promise<SessionSnapshot>
  postItems(
    items: TelemetryQueueItem[],
    accessToken: string | null,
  ): Promise<SendOutcome>
  settleAccepted(items: TelemetryQueueItem[]): void
  settleDropped(items: TelemetryQueueItem[]): void
}

export interface FlushOptions {
  // Take first-attempt items still inside their send debounce (lifecycle
  // flushes) — retry backoff (attempts > 0) is never fast-forwarded.
  includeUnsent?: boolean
  // Keep taking eligible batches until the queue holds only items waiting on
  // backoff — used on page unload so remaining first-sends still go out.
  drain?: boolean
  // Pre-resolved session to attribute this pass by. undefined reads the
  // session via hooks (normal flushes); a concrete value — including null —
  // skips the async read entirely (lifecycle flushes must not await before
  // the first request leaves).
  session?: SessionSnapshot | null
}

// One flush pass over the queue; with drain, loops until only backoff-waiting
// items remain. `now` is called whenever a timestamp is needed so a slow send
// does not eat the retry backoff measured from the failure moment.
export async function runFlushPass(
  queue: TelemetryQueue,
  hooks: DeliveryHooks,
  now: () => number,
  options: FlushOptions = {},
): Promise<void> {
  let session = options.session
  if (options.drain) {
    // Start every eligible batch's request before awaiting any response, so
    // an unload callback leaves keepalive/beacon sends for all first-send
    // items — not just the first batch.
    if (session === undefined) {
      session = await hooks.readSession()
    }
    const deliveries: Promise<void>[] = []
    for (;;) {
      const batch = queue.takeBatch(now(), options.includeUnsent ?? false)
      if (batch.length === 0) break
      deliveries.push(...deliverBatch(queue, hooks, batch, session, now))
    }
    await Promise.all(deliveries)
    return
  }
  const batch = queue.takeBatch(now(), options.includeUnsent ?? false)
  if (batch.length === 0) return
  if (session === undefined) {
    session = await hooks.readSession()
  }
  await Promise.all(deliverBatch(queue, hooks, batch, session, now))
}

// Splits a batch by the session account and starts one request per group —
// authed items ride the Bearer token, the rest go anonymously so a prior
// account's activity is never attributed to a different user.
function deliverBatch(
  queue: TelemetryQueue,
  hooks: DeliveryHooks,
  batch: TelemetryQueueItem[],
  session: SessionSnapshot | null | undefined,
  now: () => number,
): Promise<void>[] {
  const { authed, anonymous } = splitBySessionAccount(batch, session?.userId ?? null)
  return [
    deliver(queue, hooks, authed, session?.accessToken ?? null, now),
    deliver(queue, hooks, anonymous, null, now),
  ]
}

async function deliver(
  queue: TelemetryQueue,
  hooks: DeliveryHooks,
  items: TelemetryQueueItem[],
  accessToken: string | null,
  now: () => number,
): Promise<void> {
  if (items.length === 0) return
  const outcome = await hooks.postItems(items, accessToken)
  if (outcome === "accepted") {
    hooks.settleAccepted(items)
    return
  }
  if (outcome === "unconfirmed") {
    hooks.settleDropped(items)
    return
  }
  const { dropped } = queue.requeue(items, now())
  hooks.settleDropped(dropped)
}
