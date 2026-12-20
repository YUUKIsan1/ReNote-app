import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { TimeoutError } from "../async/with-timeout.ts"
import { pushServiceWorkerRegistration } from "./service-worker-registration.ts"

type ServiceWorkerStub = {
  getRegistration: (scope?: string) => Promise<unknown>
  ready: Promise<unknown>
}

function stubServiceWorker(stub: ServiceWorkerStub): () => void {
  const original = Object.getOwnPropertyDescriptor(globalThis, "navigator")
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    writable: true,
    value: { serviceWorker: stub },
  })
  return () => {
    if (original) {
      Object.defineProperty(globalThis, "navigator", original)
    }
  }
}

describe("pushServiceWorkerRegistration", () => {
  it("reuses a registration that already has an active worker", async () => {
    const activeRegistration = { active: { state: "activated" }, installing: null }
    let readyConsulted = false
    const restore = stubServiceWorker({
      getRegistration: async () => activeRegistration,
      get ready() {
        readyConsulted = true
        return new Promise(() => {})
      },
    })
    try {
      assert.equal(await pushServiceWorkerRegistration(), activeRegistration)
      assert.equal(readyConsulted, false)
    } finally {
      restore()
    }
  })

  it("does not return a still-installing registration and waits for activation", async () => {
    const installingRegistration = { active: null, installing: { state: "installing" } }
    const activatedRegistration = { active: { state: "activated" }, installing: null }
    let resolveReady!: (value: unknown) => void
    const restore = stubServiceWorker({
      getRegistration: async () => installingRegistration,
      ready: new Promise((resolve) => {
        resolveReady = resolve
      }),
    })
    try {
      const pending = pushServiceWorkerRegistration()
      let settled = false
      void pending.then(() => {
        settled = true
      })
      await new Promise((resolve) => setTimeout(resolve, 20))
      assert.equal(settled, false, "must not resolve before the worker activates")
      resolveReady(activatedRegistration)
      assert.equal(await pending, activatedRegistration)
    } finally {
      restore()
    }
  })

  it("waits on serviceWorker.ready when nothing is registered yet", async () => {
    const activatedRegistration = { active: { state: "activated" }, installing: null }
    const restore = stubServiceWorker({
      getRegistration: async () => null,
      ready: Promise.resolve(activatedRegistration),
    })
    try {
      assert.equal(await pushServiceWorkerRegistration(), activatedRegistration)
    } finally {
      restore()
    }
  })

  it("times out when the worker never activates", async () => {
    const installingRegistration = { active: null, installing: { state: "installing" } }
    const restore = stubServiceWorker({
      getRegistration: async () => installingRegistration,
      ready: new Promise(() => {}),
    })
    try {
      await assert.rejects(pushServiceWorkerRegistration(10), TimeoutError)
    } finally {
      restore()
    }
  })
})
