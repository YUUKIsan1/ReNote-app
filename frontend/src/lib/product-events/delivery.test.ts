import assert from "node:assert/strict"
import { describe, it } from "node:test"
import {
  runFlushPass,
  type DeliveryHooks,
  type FlushOptions,
  type SendOutcome,
  type SessionSnapshot,
} from "./delivery.ts"
import { TelemetryQueue, retryDelayMs, type TelemetryQueueItem } from "./queue.ts"

const NOW = Date.parse("2026-10-04T00:00:00.000Z")

function item(overrides: Partial<TelemetryQueueItem> = {}): TelemetryQueueItem {
  return {
    event: "project_revisited",
    occurred_at: "2026-10-04T00:00:00.000Z",
    surface: "web",
    account_id: "u1",
    mark_key: "u1:7",
    attempts: 0,
    next_attempt_at: NOW + 3_000, // still inside the send debounce
    properties: { project_id: "7" },
    ...overrides,
  }
}

function harness(outcome: SendOutcome = "accepted") {
  const sent: { marks: (string | null)[]; token: string | null }[] = []
  const accepted: string[] = []
  const dropped: string[] = []
  const queue = new TelemetryQueue()
  const hooks: DeliveryHooks = {
    readSession: async () => ({ userId: "u1", accessToken: "tok" }),
    postItems: async (items, accessToken) => {
      sent.push({ marks: items.map((i) => i.mark_key), token: accessToken })
      return outcome
    },
    settleAccepted: (items) => {
      for (const i of items) if (i.mark_key) accepted.push(i.mark_key)
    },
    settleDropped: (items) => {
      for (const i of items) if (i.mark_key) dropped.push(i.mark_key)
    },
  }
  return { queue, hooks, sent, accepted, dropped }
}

function pass(h: ReturnType<typeof harness>, now: () => number, options: FlushOptions = {}) {
  return runFlushPass(h.queue, h.hooks, now, options)
}

describe("runFlushPass lifecycle expedite", () => {
  it("sends a still-debounced first-send item on a lifecycle flush", async () => {
    const h = harness()
    h.queue.enqueue(item())
    await pass(h, () => NOW + 1_000, { includeUnsent: true })
    assert.equal(h.sent.length, 1)
    assert.deepEqual(h.sent[0].marks, ["u1:7"])
  })

  it("keeps the debounce on a normal timed flush", async () => {
    const h = harness()
    h.queue.enqueue(item())
    await pass(h, () => NOW + 1_000)
    assert.equal(h.sent.length, 0)
    assert.equal(h.queue.size, 1)
  })

  it("does not fast-forward retry backoff even on a lifecycle flush", async () => {
    const h = harness()
    h.queue.enqueue(item({ attempts: 1, next_attempt_at: NOW + 60_000 }))
    await pass(h, () => NOW + 1_000, { includeUnsent: true })
    assert.equal(h.sent.length, 0)
    assert.equal(h.queue.size, 1)
  })

  it("sends via the session snapshot without awaiting an async session read", async () => {
    const h = harness()
    let sessionReads = 0
    h.hooks.readSession = () => {
      sessionReads += 1
      return new Promise<SessionSnapshot>(() => {}) // never resolves
    }
    h.queue.enqueue(item())
    const snapshot: SessionSnapshot = { userId: "u1", accessToken: "snap-tok" }
    await pass(h, () => NOW + 1_000, { includeUnsent: true, drain: true, session: snapshot })
    assert.equal(sessionReads, 0)
    assert.equal(h.sent.length, 1)
    assert.equal(h.sent[0].token, "snap-tok")
  })

  it("sends anonymously when no session snapshot exists", async () => {
    const h = harness()
    h.queue.enqueue(item())
    await pass(h, () => NOW + 1_000, { includeUnsent: true, drain: true, session: null })
    assert.equal(h.sent.length, 1)
    assert.equal(h.sent[0].token, null)
  })
})

describe("runFlushPass drain", () => {
  it("sends every first-send item in batches within one lifecycle flush", async () => {
    const h = harness()
    for (let i = 0; i < 50; i += 1) {
      h.queue.enqueue(item({ mark_key: `u1:${i}` }))
    }
    await pass(h, () => NOW + 1_000, {
      includeUnsent: true,
      drain: true,
      session: { userId: "u1", accessToken: "tok" },
    })
    const total = h.sent.reduce((n, s) => n + s.marks.length, 0)
    assert.equal(total, 50)
    assert.equal(h.queue.size, 0)
  })

  it("leaves backoff-waiting items for the normal timer", async () => {
    const h = harness()
    h.queue.enqueue(item({ mark_key: "fresh" }))
    h.queue.enqueue(item({ mark_key: "retrying", attempts: 1, next_attempt_at: NOW + 60_000 }))
    await pass(h, () => NOW + 1_000, {
      includeUnsent: true,
      drain: true,
      session: { userId: "u1", accessToken: "tok" },
    })
    const total = h.sent.reduce((n, s) => n + s.marks.length, 0)
    assert.equal(total, 1)
    assert.deepEqual(h.sent[0].marks, ["fresh"])
    assert.equal(h.queue.size, 1)
  })

  it("starts every batch's request before the first response resolves", async () => {
    const h = harness()
    const resolvers: ((outcome: SendOutcome) => void)[] = []
    h.hooks.postItems = (items) => {
      h.sent.push({ marks: items.map((i) => i.mark_key), token: "tok" })
      return new Promise<SendOutcome>((resolve) => resolvers.push(resolve))
    }
    for (let i = 0; i < 50; i += 1) {
      h.queue.enqueue(item({ mark_key: `u1:${i}` }))
    }
    const pending = pass(h, () => NOW + 1_000, {
      includeUnsent: true,
      drain: true,
      session: { userId: "u1", accessToken: "tok" },
    })
    // Before any response resolves, every first-send item's POST has started.
    const started = h.sent.reduce((n, s) => n + s.marks.length, 0)
    assert.equal(started, 50)
    assert.equal(resolvers.length, 3)

    resolvers.forEach((resolve) => resolve("accepted"))
    await pending
    assert.equal(h.accepted.length, 50)
    assert.equal(h.queue.size, 0)
  })

  it("requeues drain-time failures for the normal timer with backoff", async () => {
    const h = harness()
    const resolvers: ((outcome: SendOutcome) => void)[] = []
    h.hooks.postItems = (items) => {
      h.sent.push({ marks: items.map((i) => i.mark_key), token: "tok" })
      return new Promise<SendOutcome>((resolve) => resolvers.push(resolve))
    }
    for (let i = 0; i < 25; i += 1) {
      h.queue.enqueue(item({ mark_key: `u1:${i}` }))
    }
    const pending = pass(h, () => NOW, {
      includeUnsent: true,
      drain: true,
      session: { userId: "u1", accessToken: "tok" },
    })
    resolvers[0]("accepted")
    resolvers[1]("retry")
    await pending
    assert.equal(h.accepted.length, 20)
    assert.equal(h.queue.size, 5)
    assert.equal(h.queue.takeBatch(NOW).length, 0)
    assert.equal(h.queue.takeBatch(NOW + retryDelayMs(1)).length, 5)
  })
})

describe("runFlushPass delivery", () => {
  it("settles accepted items", async () => {
    const h = harness("accepted")
    h.queue.enqueue(item({ next_attempt_at: NOW }))
    await pass(h, () => NOW)
    assert.deepEqual(h.accepted, ["u1:7"])
    assert.equal(h.queue.size, 0)
  })

  it("sends a different account's events anonymously", async () => {
    const h = harness()
    h.queue.enqueue(item({ account_id: "user-a", next_attempt_at: NOW }))
    await pass(h, () => NOW)
    assert.equal(h.sent.length, 1)
    assert.equal(h.sent[0].token, null)
  })

  it("settles unconfirmed (beacon) items as dropped, not accepted", async () => {
    const h = harness("unconfirmed")
    h.queue.enqueue(item({ next_attempt_at: NOW }))
    await pass(h, () => NOW)
    assert.equal(h.accepted.length, 0)
    assert.deepEqual(h.dropped, ["u1:7"])
  })

  it("measures retry backoff from the failure moment, not the pass start", async () => {
    let clock = NOW
    const h = harness("accepted")
    h.hooks.postItems = async (items) => {
      clock += 6_000 // the send itself took 6s before failing
      h.sent.push({ marks: items.map((i) => i.mark_key), token: null })
      return "retry"
    }
    h.queue.enqueue(item({ next_attempt_at: NOW }))
    await pass(h, () => clock)
    const failedAt = NOW + 6_000
    assert.equal(h.queue.takeBatch(failedAt + retryDelayMs(1) - 1).length, 0)
    assert.equal(h.queue.takeBatch(failedAt + retryDelayMs(1)).length, 1)
  })
})
