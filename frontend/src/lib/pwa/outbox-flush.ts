export type FlushOutcome = {
  sent: number
  failed: number
  remaining: number
}

export type OutboxEntry = {
  id: number
  userId?: string
  method: string
  path: string
  body: string
  idempotencyKey: string
  failedAt?: number
  previousStatus?: string
  previousOption?: string | null
}

export type FlushStore = {
  list(): Promise<OutboxEntry[]>
  remove(id: number, key?: string): Promise<void>
  markFailed(id: number, error: string, key?: string): Promise<void>
}

export type FlushSendResult =
  | { ok: true }
  | { ok: false; retryable: boolean; error?: string }

export type FlushSend = (item: OutboxEntry) => Promise<FlushSendResult>

// Returning false stops the flush before the item is sent (e.g. the signed-in
// account changed mid-flight or sign-out started). The item is kept.
export type FlushGate = (item: OutboxEntry) => Promise<boolean>

/**
 * Drains the outbox in insertion order.
 * - Already-failed items (failedAt set) are kept and skipped.
 * - A retryable failure (network down, 401, 5xx, rate limit) or a false gate
 *   stops the flush so ordering is preserved and nothing is lost.
 * - A definitive failure (4xx) marks the item failed but keeps it — the UI
 *   surfaces it so the user can copy and re-enter the content.
 */
export async function flushOutbox(
  store: FlushStore,
  send: FlushSend,
  gate?: FlushGate,
): Promise<FlushOutcome> {
  const items = await store.list()
  const pending = items.filter((item) => item.failedAt == null).length
  const alreadyFailed = items.length - pending
  let sent = 0
  let newlyFailed = 0

  const outcome = (remaining: number): FlushOutcome => ({
    sent,
    failed: alreadyFailed + newlyFailed,
    remaining,
  })

  for (const item of items) {
    if (item.failedAt != null) continue
    if (gate && !(await gate(item))) {
      return outcome(pending - sent - newlyFailed)
    }
    try {
      const result = await send(item)
      if (!result.ok && result.retryable) {
        return outcome(pending - sent - newlyFailed)
      }
      if (result.ok) {
        sent += 1
        await store.remove(item.id, item.idempotencyKey)
      } else {
        newlyFailed += 1
        await store.markFailed(item.id, result.error ?? "send failed", item.idempotencyKey)
      }
    } catch {
      return outcome(pending - sent - newlyFailed)
    }
  }
  return outcome(0)
}
