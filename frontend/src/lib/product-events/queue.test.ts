import assert from "node:assert/strict"
import { describe, it } from "node:test"
import {
  MAX_BATCH,
  MAX_SEND_ATTEMPTS,
  QUEUE_LIMIT,
  TelemetryQueue,
  retryDelayMs,
  splitBySessionAccount,
  type TelemetryQueueItem,
} from "./queue.ts"

const NOW = Date.parse("2026-10-04T00:00:00.000Z")

function item(overrides: Partial<TelemetryQueueItem> = {}): TelemetryQueueItem {
  return {
    event: "project_revisited",
    occurred_at: "2026-10-04T00:00:00.000Z",
    surface: "web",
    account_id: "u1",
    mark_key: "u1:7",
    attempts: 0,
    next_attempt_at: NOW,
    properties: { project_id: "7" },
    ...overrides,
  }
}

describe("TelemetryQueue.enqueue", () => {
  it("signals flush readiness at MAX_BATCH", () => {
    const queue = new TelemetryQueue()
    let ready = false
    for (let i = 0; i < MAX_BATCH - 1; i += 1) ready = queue.enqueue(item()).batchReady
    assert.equal(ready, false)
    assert.equal(queue.enqueue(item()).batchReady, true)
  })

  it("returns items evicted by the backlog cap so their marks can be released", () => {
    const queue = new TelemetryQueue()
    for (let i = 0; i < QUEUE_LIMIT; i += 1) {
      queue.enqueue(item({ mark_key: `u1:${i}` }))
    }
    const { evicted } = queue.enqueue(item({ mark_key: "u1:late" }))
    assert.equal(evicted.length, 1)
    assert.equal(evicted[0].mark_key, "u1:0")
    assert.equal(queue.size, QUEUE_LIMIT)
  })
})

describe("TelemetryQueue.takeBatch", () => {
  it("takes at most MAX_BATCH items", () => {
    const queue = new TelemetryQueue()
    for (let i = 0; i < MAX_BATCH + 3; i += 1) queue.enqueue(item())
    assert.equal(queue.takeBatch(NOW).length, MAX_BATCH)
    assert.equal(queue.size, 3)
  })

  it("skips items whose retry backoff has not elapsed", () => {
    const queue = new TelemetryQueue()
    queue.enqueue(item({ mark_key: "eligible", next_attempt_at: NOW }))
    queue.enqueue(item({ mark_key: "waiting", next_attempt_at: NOW + 10_000 }))
    const batch = queue.takeBatch(NOW)
    assert.deepEqual(batch.map((i) => i.mark_key), ["eligible"])
    assert.equal(queue.size, 1)
  })
})

describe("TelemetryQueue.nextWakeAt", () => {
  it("returns the earliest eligibility time or null when empty", () => {
    const queue = new TelemetryQueue()
    assert.equal(queue.nextWakeAt(), null)
    queue.enqueue(item({ next_attempt_at: NOW + 10_000 }))
    queue.enqueue(item({ next_attempt_at: NOW + 5_000 }))
    assert.equal(queue.nextWakeAt(), NOW + 5_000)
  })
})

describe("TelemetryQueue.requeue", () => {
  it("backs off retries and drops items at the attempt cap", () => {
    const queue = new TelemetryQueue()
    const batch = [item(), item()]

    const first = queue.requeue(batch, NOW)
    assert.equal(first.dropped.length, 0)
    assert.equal(batch[0].attempts, 1)
    assert.equal(batch[0].next_attempt_at, NOW + retryDelayMs(1))
    assert.equal(queue.size, 2)

    queue.requeue(queue.takeBatch(NOW + retryDelayMs(1)), NOW + retryDelayMs(1))
    const third = queue.requeue(
      queue.takeBatch(NOW + retryDelayMs(1) + retryDelayMs(2)),
      NOW + retryDelayMs(1) + retryDelayMs(2),
    )
    assert.equal(third.dropped.length, 2)
    assert.equal(queue.size, 0)
    assert.equal(batch[0].attempts, MAX_SEND_ATTEMPTS)
  })

  it("includes items evicted by the backlog cap in the dropped result", () => {
    const queue = new TelemetryQueue()
    for (let i = 0; i < QUEUE_LIMIT; i += 1) queue.enqueue(item({ mark_key: `q:${i}` }))
    const { dropped } = queue.requeue([item(), item()], NOW)
    assert.equal(dropped.length, 2)
    assert.equal(queue.size, QUEUE_LIMIT)
  })
})

describe("TelemetryQueue drain", () => {
  it("drains a backlog larger than one batch across successive takeBatch calls", () => {
    const queue = new TelemetryQueue()
    for (let i = 0; i < 50; i += 1) queue.enqueue(item({ mark_key: `u1:${i}` }))
    const sent: string[] = []
    let batch = queue.takeBatch(NOW)
    while (batch.length > 0) {
      sent.push(...batch.map((i) => String(i.mark_key)))
      batch = queue.takeBatch(NOW)
    }
    assert.equal(sent.length, 50)
    assert.equal(queue.size, 0)
    assert.equal(queue.nextWakeAt(), null)
  })
})

describe("splitBySessionAccount", () => {
  it("sends only the current session account's events with the token", () => {
    const batch = [
      item({ account_id: "user-a" }),
      item({ account_id: "user-b" }),
      item({ account_id: null }),
    ]
    const { authed, anonymous } = splitBySessionAccount(batch, "user-b")
    assert.deepEqual(authed.map((i) => i.account_id), ["user-b"])
    assert.deepEqual(anonymous.map((i) => i.account_id), ["user-a", null])
  })

  it("sends everything anonymously without a session", () => {
    const batch = [item({ account_id: "user-a" }), item({ account_id: null })]
    const { authed, anonymous } = splitBySessionAccount(batch, null)
    assert.equal(authed.length, 0)
    assert.equal(anonymous.length, 2)
  })
})
