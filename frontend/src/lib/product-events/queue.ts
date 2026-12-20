// Pure queue state machine for product telemetry — no browser or @/ imports so
// node --test can cover the retry/account boundaries.

export const MAX_BATCH = 20
export const QUEUE_LIMIT = 100
export const MAX_SEND_ATTEMPTS = 3
const RETRY_BASE_DELAY_MS = 5_000
const RETRY_MAX_DELAY_MS = 60_000

export interface TelemetryQueueItem {
  event: string
  occurred_at: string
  surface: "web"
  // Supabase user id captured when the event happened. Only events whose
  // account still matches the flush-time session may ride its Bearer token;
  // everything else is sent anonymously via anonymous_id.
  account_id: string | null
  // Dedup mark to persist once the server accepts this event.
  mark_key: string | null
  attempts: number
  // Epoch ms when this item becomes eligible to send — enforces retry backoff.
  next_attempt_at: number
  properties: Record<string, string>
}

export function retryDelayMs(attempts: number): number {
  return Math.min(RETRY_MAX_DELAY_MS, RETRY_BASE_DELAY_MS * 2 ** (attempts - 1))
}

export class TelemetryQueue {
  private items: TelemetryQueueItem[] = []

  get size(): number {
    return this.items.length
  }

  // Adds an item; returns the items evicted by the backlog cap (their callers
  // still need to be settled) and whether a full batch is ready.
  enqueue(item: TelemetryQueueItem): {
    evicted: TelemetryQueueItem[]
    batchReady: boolean
  } {
    this.items.push(item)
    const evicted = this.trim()
    return { evicted, batchReady: this.items.length >= MAX_BATCH }
  }

  // Items eligible to send at `now`, at most MAX_BATCH. includeUnsent also
  // takes first-attempt items still inside their send debounce (lifecycle
  // flushes) without fast-forwarding retry backoff.
  takeBatch(now: number, includeUnsent = false): TelemetryQueueItem[] {
    const batch: TelemetryQueueItem[] = []
    const rest: TelemetryQueueItem[] = []
    for (const item of this.items) {
      const eligible =
        item.next_attempt_at <= now || (includeUnsent && item.attempts === 0)
      if (batch.length < MAX_BATCH && eligible) batch.push(item)
      else rest.push(item)
    }
    this.items = rest
    return batch
  }

  // Earliest epoch ms at which some queued item becomes sendable, or null when
  // empty — drives the single flush scheduler.
  nextWakeAt(): number | null {
    let earliest: number | null = null
    for (const item of this.items) {
      earliest =
        earliest == null ? item.next_attempt_at : Math.min(earliest, item.next_attempt_at)
    }
    return earliest
  }

  // Requeues a failed batch, giving each kept item a backoff wake time. Items
  // that exhausted MAX_SEND_ATTEMPTS or were evicted by the backlog cap are
  // returned so their pending marks can be released.
  requeue(batch: TelemetryQueueItem[], now: number): {
    dropped: TelemetryQueueItem[]
  } {
    const dropped: TelemetryQueueItem[] = []
    for (const item of batch) {
      item.attempts += 1
      if (item.attempts >= MAX_SEND_ATTEMPTS) {
        dropped.push(item)
        continue
      }
      item.next_attempt_at = now + retryDelayMs(item.attempts)
      this.items.push(item)
    }
    dropped.push(...this.trim())
    return { dropped }
  }

  private trim(): TelemetryQueueItem[] {
    if (this.items.length <= QUEUE_LIMIT) return []
    return this.items.splice(0, this.items.length - QUEUE_LIMIT)
  }
}

export function splitBySessionAccount(
  batch: TelemetryQueueItem[],
  sessionUserId: string | null,
): { authed: TelemetryQueueItem[]; anonymous: TelemetryQueueItem[] } {
  const authed: TelemetryQueueItem[] = []
  const anonymous: TelemetryQueueItem[] = []
  for (const item of batch) {
    if (sessionUserId && item.account_id === sessionUserId) authed.push(item)
    else anonymous.push(item)
  }
  return { authed, anonymous }
}
