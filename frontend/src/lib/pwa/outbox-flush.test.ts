import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { flushOutbox, type FlushStore } from "./outbox-flush.ts"
import { isQueueableSendFailure, sendOrQueue, QueuedOfflineError } from "./outbox.ts"

function store(items: Array<Record<string, unknown>>): FlushStore & { removed: number[]; marked: Array<[number, string]> } {
  const removed: number[] = []
  const marked: Array<[number, string]> = []
  return {
    removed,
    marked,
    async list() {
      return items as never
    },
    async remove(id: number) {
      removed.push(id)
    },
    async markFailed(id: number, error: string) {
      marked.push([id, error])
    },
  }
}

const item = (id: number, extra: Record<string, unknown> = {}) => ({
  id,
  userId: "u1",
  method: "POST",
  path: "/api/v1/memos",
  body: "{}",
  idempotencyKey: `k${id}`,
  ...extra,
})

describe("flushOutbox", () => {
  it("sends in order and removes delivered items", async () => {
    const s = store([item(1), item(2)])
    const sent: string[] = []
    const result = await flushOutbox(s, async (i) => {
      sent.push(i.idempotencyKey)
      return { ok: true }
    })
    assert.deepEqual(sent, ["k1", "k2"])
    assert.deepEqual(s.removed, [1, 2])
    assert.deepEqual(result, { sent: 2, failed: 0, remaining: 0 })
  })

  it("stops on a retryable failure so ordering is preserved", async () => {
    const s = store([item(1), item(2), item(3)])
    const result = await flushOutbox(s, async (i) =>
      i.id === 2 ? { ok: false, retryable: true } : { ok: true })
    assert.deepEqual(s.removed, [1])
    assert.deepEqual(result, { sent: 1, failed: 0, remaining: 2 })
  })

  it("marks definitive failures failed but keeps the item", async () => {
    const s = store([item(1), item(2)])
    const result = await flushOutbox(s, async (i) =>
      i.id === 1 ? { ok: false, retryable: false, error: "validation" } : { ok: true })
    assert.deepEqual(s.removed, [2])
    assert.deepEqual(s.marked, [[1, "validation"]])
    assert.deepEqual(result, { sent: 1, failed: 1, remaining: 0 })
  })

  it("skips items already marked failed without resending", async () => {
    const s = store([item(1, { failedAt: 1 }), item(2)])
    const sentIds: number[] = []
    const result = await flushOutbox(s, async (i) => {
      sentIds.push(i.id)
      return { ok: true }
    })
    assert.deepEqual(sentIds, [2])
    assert.deepEqual(result, { sent: 1, failed: 1, remaining: 0 })
  })

  it("stops when the gate rejects the item (account switch / sign-out)", async () => {
    const s = store([item(1), item(2)])
    let calls = 0
    const result = await flushOutbox(
      s,
      async () => {
        calls += 1
        return { ok: true }
      },
      async (i) => i.userId === "u1",
    )
    const changed = store([item(1), item(2, { userId: "u1" }), item(3)])
    const result2 = await flushOutbox(
      changed,
      async () => {
        calls += 1
        return { ok: true }
      },
      async (i) => i.userId === "u1" && calls < 3,
    )
    assert.deepEqual(result, { sent: 2, failed: 0, remaining: 0 })
    assert.equal(result2.sent, 1)
    assert.equal(result2.remaining, 2)
    assert.equal(changed.removed.length, 1)
  })

  it("treats a thrown send as retryable and stops", async () => {
    const s = store([item(1)])
    const result = await flushOutbox(s, async () => {
      throw new TypeError("fetch failed")
    })
    assert.deepEqual(result, { sent: 0, failed: 0, remaining: 1 })
  })
})

describe("sendOrQueue", () => {
  const networkError = () => Object.assign(new Error("x"), { status: 0, error: { code: "network_error", message: "x" } })
  const request = { method: "POST", path: "/api/v1/memos", body: "{}" }

  it("resolves the owner BEFORE the first send", async () => {
    const order: string[] = []
    await sendOrQueue(
      request,
      async () => {
        order.push("send")
        return {}
      },
      {
        readUserId: async () => {
          order.push("readUserId")
          return "A"
        },
        enqueue: async () => {},
      },
    )
    assert.deepEqual(order, ["readUserId", "send"])
  })

  it("queues under the pinned owner when the session switches mid-send", async () => {
    // Regression: POST in flight under A → session cache flips to B → the
    // response is lost to a network error. The body must be filed under A.
    let subject = "A"
    const enqueued: Array<[string, string]> = []
    await assert.rejects(
      sendOrQueue(
        request,
        async () => {
          subject = "B" // account switch while the POST is in flight
          throw networkError()
        },
        {
          readUserId: async () => subject,
          enqueue: async (userId, entry) => {
            enqueued.push([userId, entry.idempotencyKey])
          },
        },
      ),
      QueuedOfflineError,
    )
    assert.equal(enqueued.length, 1)
    assert.equal(enqueued[0][0], "A")
  })

  it("reuses the same key for the first send and the queued retry", async () => {
    let sentKey = ""
    const enqueued: string[] = []
    await assert.rejects(
      sendOrQueue(
        request,
        async (key) => {
          sentKey = key
          throw networkError()
        },
        { readUserId: async () => "A", enqueue: async (_u, e) => void enqueued.push(e.idempotencyKey) },
      ),
      QueuedOfflineError,
    )
    assert.deepEqual(enqueued, [sentKey])
  })

  it("queues under the pinned owner when the send refuses a mismatched session", async () => {
    // Cache-expiry boundary: owner resolved as A, but the live session read
    // inside the owner-verified wrapper is B → it throws session_mismatch
    // before fetching. The draft still files under A, never under B.
    const mismatch = () =>
      Object.assign(new Error("x"), { status: 0, error: { code: "session_mismatch", message: "x" } })
    const enqueued: Array<[string, string]> = []
    await assert.rejects(
      sendOrQueue(
        request,
        async (_key, expected) => {
          assert.equal(expected, "A") // owner handed to the send for verification
          throw mismatch()
        },
        {
          readUserId: async () => "A",
          enqueue: async (userId, entry) => void enqueued.push([userId, entry.idempotencyKey]),
          queueable: (e) =>
            isQueueableSendFailure(e) ||
            (e as { error?: { code?: string } }).error?.code === "session_mismatch",
        },
      ),
      QueuedOfflineError,
    )
    assert.deepEqual(enqueued.map(([u]) => u), ["A"])
  })

  it("does not queue HTTP-level failures or when sign-out aborted the flush", async () => {
    const enqueued: number[] = []
    const deps = {
      readUserId: async () => "A",
      enqueue: async () => void enqueued.push(1),
      aborted: () => true,
    }
    await assert.rejects(
      sendOrQueue(request, async () => {
        throw networkError()
      }, deps),
      (e: Error) => !(e instanceof QueuedOfflineError),
    )
    assert.equal(enqueued.length, 0)
  })

  it("does not queue when there is no signed-in owner", async () => {
    const enqueued: number[] = []
    await assert.rejects(
      sendOrQueue(request, async () => {
        throw networkError()
      }, { readUserId: async () => null, enqueue: async () => void enqueued.push(1) }),
      (e: Error) => !(e instanceof QueuedOfflineError),
    )
    assert.equal(enqueued.length, 0)
  })

  it("skips the send and queues under the persisted owner when clearly offline", async () => {
    // Regression for review feedback: with navigator.onLine === false the
    // draft must be filed immediately — the send attempt's session read can
    // stall for ~8s on an offline refresh and the fetch is doomed anyway.
    let sendCalled = false
    const enqueued: Array<[string, string]> = []
    await assert.rejects(
      sendOrQueue(
        request,
        async () => {
          sendCalled = true
          return {}
        },
        {
          isOffline: () => true,
          readOfflineUserId: async () => "A",
          readUserId: async () => {
            throw new Error("slow session read must not run while clearly offline")
          },
          enqueue: async (userId, entry) => void enqueued.push([userId, entry.idempotencyKey]),
        },
      ),
      QueuedOfflineError,
    )
    assert.equal(sendCalled, false)
    assert.deepEqual(enqueued.map(([u]) => u), ["A"])
  })

  it("does not queue while clearly offline when there is no persisted owner or the flush aborted", async () => {
    const enqueued: number[] = []
    await assert.rejects(
      sendOrQueue(
        request,
        async () => ({}),
        {
          isOffline: () => true,
          readOfflineUserId: async () => null,
          readUserId: async () => "A",
          enqueue: async () => void enqueued.push(1),
        },
      ),
      (e: Error) => !(e instanceof QueuedOfflineError),
    )
    await assert.rejects(
      sendOrQueue(
        request,
        async () => ({}),
        {
          isOffline: () => true,
          readOfflineUserId: async () => "A",
          readUserId: async () => "A",
          enqueue: async () => void enqueued.push(1),
          aborted: () => true,
        },
      ),
      (e: Error) => !(e instanceof QueuedOfflineError),
    )
    assert.equal(enqueued.length, 0)
  })
})

describe("isQueueableSendFailure", () => {
  const apiError = (status: number, code: string) =>
    Object.assign(new Error("x"), { status, error: { code, message: "x" } })

  it("queues network transport failures", () => {
    assert.equal(isQueueableSendFailure(apiError(0, "network_error")), true)
    assert.equal(isQueueableSendFailure(new TypeError("fetch failed")), true)
  })

  it("does not queue HTTP responses or aborts", () => {
    assert.equal(isQueueableSendFailure(apiError(400, "invalid")), false)
    assert.equal(isQueueableSendFailure(apiError(401, "unauthorized")), false)
    assert.equal(isQueueableSendFailure(apiError(500, "internal")), false)
    assert.equal(isQueueableSendFailure(apiError(0, "aborted")), false)
  })
})
