import assert from "node:assert/strict"
import { register } from "node:module"
import { after, before, describe, it } from "node:test"
import type { ReactElement } from "react"

type SerwistHandler = () => void

declare global {
  var __updatePromptTest: {
    pathname: string
    useSerwist: () => {
      serwist: {
        addEventListener: (type: string, fn: SerwistHandler) => void
        removeEventListener: (type: string, fn: SerwistHandler) => void
        messageSkipWaiting: () => void
        update: () => Promise<void>
      }
    }
    supabase: () => {
      auth: {
        getSession: () => Promise<{ data: { session: { access_token: string } | null } }>
        onAuthStateChange: () => { data: { subscription: { unsubscribe: () => void } } }
      }
    }
  }
}

const handlers = new Map<string, SerwistHandler>()
// Identity must stay stable. A new object every render re-runs the waiting
// effect and would show the prompt again after the user presses あとで.
const serwist = {
  addEventListener: (type: string, fn: SerwistHandler) => handlers.set(type, fn),
  removeEventListener: (type: string) => handlers.delete(type),
  messageSkipWaiting: () => {},
  update: async () => {},
}

globalThis.__updatePromptTest = {
  pathname: "/posts",
  useSerwist: () => ({ serwist }),
  supabase: () => ({
    auth: {
      getSession: async () => ({ data: { session: { access_token: "test" } } }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }),
    },
  }),
}

type StageProps = { app: boolean; dialog: "task" | "heroui" | "late" | null }

let createElement: (...args: never[]) => ReactElement
let useLayoutEffect: (effect: () => void | (() => void), deps: unknown[]) => void
let act: (typeof import("react"))["act"]
let createRoot: (typeof import("react-dom/client"))["createRoot"]
let UpdatePrompt: () => ReactElement | null
let domWindow: { happyDOM: { close: () => Promise<void> } }

function promptVisible() {
  return document.querySelector("[data-update-prompt] [role='alertdialog']") != null
}

function blockingDialogCount() {
  return Array.from(document.querySelectorAll("[role='dialog']")).filter(
    (element) => element.closest("[data-update-prompt]") == null,
  ).length
}

function laterButtonFocused() {
  const button = Array.from(document.querySelectorAll("button")).find((entry) => entry.textContent === "あとで")
  return button != null && document.activeElement === button
}

function LateDialog() {
  useLayoutEffect(() => {
    const element = document.createElement("section")
    element.setAttribute("role", "dialog")
    element.setAttribute("aria-modal", "true")
    element.dataset.lateDialog = "true"
    document.body.appendChild(element)
    return () => element.remove()
  }, [])
  return null
}

function Stage({ app, dialog }: StageProps) {
  globalThis.__updatePromptTest.pathname = app ? "/dashboard" : "/posts"
  const dialogElement =
    dialog === "task"
      ? createElement("section", {
          role: "dialog",
          "aria-modal": "true",
          "aria-label": "作業",
          style: { width: "320px", height: "480px" },
        })
      : dialog === "heroui"
        ? createElement("section", {
            role: "dialog",
            "data-slot": "modal-dialog",
            "aria-label": "作業",
            style: { width: "320px", height: "480px" },
          })
        : dialog === "late"
          ? createElement(LateDialog)
          : null
  return createElement("div", null, createElement(UpdatePrompt), dialogElement)
}

async function mount(props: StageProps) {
  const container = document.createElement("div")
  document.body.appendChild(container)
  const root = createRoot(container)
  await act(async () => {
    root.render(createElement(Stage, props))
  })
  // Auth resolves and the already-waiting worker asks to show the prompt.
  await act(async () => {
    await Promise.resolve()
    handlers.get("waiting")?.()
    await Promise.resolve()
  })
  return {
    async render(next: StageProps) {
      await act(async () => {
        root.render(createElement(Stage, next))
      })
    },
    async unmount() {
      await act(() => {
        root.unmount()
      })
      container.remove()
    },
  }
}

describe("update prompt versus modals opened by React", () => {
  before(async () => {
    await register("./update-prompt-test-loader.mjs", import.meta.url)
    const { Window } = await import("happy-dom")
    const window = new Window({ url: "http://localhost/", width: 375, height: 812 })
    domWindow = window
    const globals = {
      window,
      document: window.document,
      navigator: window.navigator,
      HTMLElement: window.HTMLElement,
      Element: window.Element,
      Node: window.Node,
      DocumentFragment: window.DocumentFragment,
      MutationObserver: window.MutationObserver,
      Event: window.Event,
      KeyboardEvent: window.KeyboardEvent,
      MouseEvent: window.MouseEvent,
      getComputedStyle: window.getComputedStyle.bind(window),
      requestAnimationFrame: window.requestAnimationFrame.bind(window),
      cancelAnimationFrame: window.cancelAnimationFrame.bind(window),
      IS_REACT_ACT_ENVIRONMENT: true,
    }
    for (const [name, value] of Object.entries(globals)) {
      Object.defineProperty(globalThis, name, { configurable: true, writable: true, value })
    }
    Object.defineProperty(window.navigator, "serviceWorker", {
      configurable: true,
      value: {
        controller: { scriptURL: "/sw.js" },
        getRegistration: async () => ({ waiting: { scriptURL: "/sw.js" } }),
        addEventListener() {},
        removeEventListener() {},
      },
    })

    const react = await import("react")
    createElement = react.createElement as never
    useLayoutEffect = react.useLayoutEffect
    act = react.act
    createRoot = (await import("react-dom/client")).createRoot
    UpdatePrompt = (await import("../../components/pwa/UpdatePrompt.tsx")).UpdatePrompt
  })

  after(async () => {
    await domWindow?.happyDOM.close()
  })

  it("shows the prompt when the same update enters the app and removes the dialog", async () => {
    const view = await mount({ app: false, dialog: "task" })
    assert.equal(promptVisible(), false)
    assert.equal(blockingDialogCount(), 1)

    await view.render({ app: true, dialog: null })

    assert.equal(blockingDialogCount(), 0)
    assert.equal(promptVisible(), true)
    await view.unmount()
  })

  it("holds the prompt when the same update enters the app and opens a dialog", async () => {
    const view = await mount({ app: false, dialog: null })
    assert.equal(promptVisible(), false)

    await view.render({ app: true, dialog: "heroui" })

    assert.equal(blockingDialogCount(), 1)
    assert.equal(promptVisible(), false)
    assert.equal(laterButtonFocused(), false)

    await view.render({ app: true, dialog: null })

    assert.equal(blockingDialogCount(), 0)
    assert.equal(promptVisible(), true)
    assert.equal(document.querySelectorAll("[data-update-prompt]").length, 1)
    await view.unmount()
  })

  it("defers the update until the native search dialog closes", async () => {
    const search = document.createElement("dialog")
    document.body.append(search)
    search.showModal()
    const view = await mount({ app: true, dialog: null })
    try {
      assert.equal(promptVisible(), false)
      await act(async () => { search.close() })
      await view.render({ app: true, dialog: null })
      assert.equal(promptVisible(), true)
    } finally {
      await view.unmount()
      search.remove()
    }
  })

  it("holds the prompt when a dialog is inserted by a later layout effect", async () => {
    const view = await mount({ app: true, dialog: "late" })
    assert.equal(document.querySelector("[data-late-dialog]") == null, false)
    assert.equal(promptVisible(), false)
    await view.unmount()
  })

  it("keeps a dismissed prompt hidden and restores a pending one after leaving the app", async () => {
    const view = await mount({ app: true, dialog: null })
    assert.equal(promptVisible(), true)

    await act(async () => {
      const button = Array.from(document.querySelectorAll("button")).find((entry) => entry.textContent === "あとで")
      button?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
    })
    assert.equal(promptVisible(), false)

    await view.render({ app: false, dialog: null })
    await view.render({ app: true, dialog: null })
    assert.equal(promptVisible(), false)

    await view.unmount()
    const again = await mount({ app: false, dialog: null })
    assert.equal(promptVisible(), false)
    await again.render({ app: true, dialog: null })
    assert.equal(promptVisible(), true)
    await again.unmount()
  })
})
