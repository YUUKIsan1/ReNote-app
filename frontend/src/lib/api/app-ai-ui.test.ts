import assert from "node:assert/strict"
import { after, test, type TestContext } from "node:test"
import { createRequire } from "node:module"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
const frontend = fileURLToPath(new URL("../../../", import.meta.url)),
  req = createRequire(join(frontend, "package.json"))
const { build, stop } = req("esbuild"),
  { Window } = req("happy-dom"),
  dir = mkdtempSync(join(tmpdir(), "renote-assistant-ui-"))
await build({
  absWorkingDir: frontend,
  outfile: join(dir, "fixture.cjs"),
  bundle: true,
  platform: "node",
  format: "cjs",
  logLevel: "silent",
  define: { "process.env.NEXT_PUBLIC_APP_AI_ENABLED": '"true"' },
  stdin: {
    contents: `export {act,createElement} from "react";export {createRoot} from "react-dom/client";
    export * from "./src/components/assistant/AppAI";export * from "./src/components/assistant/TaskAssistant";
    export {invalidateAssistant} from "./src/lib/api/assistant-events";`,
    resolveDir: frontend,
    loader: "tsx",
  },
  plugins: [
    {
      name: "assistant",
      setup(b) {
        b.onResolve({ filter: /^(?:react|react-dom)(?:\/.*)?$/ }, (a) => ({ path: req.resolve(a.path), external: true }))
        b.onResolve({ filter: /^(@\/lib\/api\/(client|tasks)|@\/components\/sheets\/SheetOwner)$/ }, (a) => ({
          path: a.path,
          namespace: "mock",
        }))
        b.onLoad({ filter: /.*/, namespace: "mock" }, () => ({
          loader: "js",
          contents: `
      export const SheetOwner=({children})=>children(globalThis.fixture.owner)
      export const readFreshBrowserSessionUserId=async()=>globalThis.fixture.owner
      export const createTask=(...args)=>globalThis.fixture.save(...args)
      export const apiFetchForOwner=(path,owner,init)=>globalThis.fixture.fetch(path,owner,init)`,
        }))
      },
    },
  ],
})
const win = new Window({ url: "https://app.example/tasks" })
for (const name of [
  "window",
  "document",
  "navigator",
  "Node",
  "Element",
  "HTMLElement",
  "Event",
  "MouseEvent",
  "MutationObserver",
])
  Object.defineProperty(globalThis, name, { configurable: true, value: name === "window" ? win : win[name] })
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
const channels = new Set<object>()
Object.defineProperty(win, "BroadcastChannel", {
  configurable: true,
  value: class {
    constructor() {
      channels.add(this)
    }
    postMessage() {}
    close() {
      channels.delete(this)
    }
  },
})
const ui = req(join(dir, "fixture.cjs"))
const { act, createElement, createRoot } = ui
after(async () => {
  stop()
  await win.happyDOM.close()
  rmSync(dir, { recursive: true, force: true })
  assert.equal(channels.size, 0)
})

async function mount(t: TestContext, name: string, enabled = true) {
  const calls: string[] = [],
    saved: unknown[][] = []
  const f = {
    owner: "test-owner",
    enabled,
    valid: true,
    mode: "ok",
    release: () => {},
    async fetch(path: string, owner: string, init: RequestInit) {
      assert.equal(owner, f.owner)
      assert.equal(path, "/api/v1/app_ai")
      assert.equal(init.cache, "no-store")
      const body = JSON.parse(String(init.body))
      calls.push(body.check ? "check" : body.action)
      if (body.action === "configure") f.enabled = body.enabled
      if (["configure", "settings"].includes(body.action))
        return { version: "test-version", enabled: f.enabled, available: true }
      if (body.action === "projects") return [{ id: "2", name: "ReNote" }]
      if (body.check) {
        if (!f.valid) throw Error("unavailable")
        return { valid: true }
      }
      if (f.mode === "pending")
        await new Promise<void>((resolve) => {
          f.release = resolve
        })
      if (f.mode === "failed") throw Error("private-error")
      if (body.action === "parse") return { priority: "高" }
      return {
        items:
          f.mode === "empty"
            ? []
            : body.action === "summary"
              ? ["確認済みの抜粋"]
              : [{ id: "3", title: "資料を直す", reason: "今日が期限" }],
        stamp: "test-stamp",
      }
    },
    async save(...args: unknown[][]) {
      saved.push(args)
      return { id: "8" }
    },
  }
  Object.assign(globalThis, { fixture: f })
  const box = win.document.createElement("div")
  win.document.body.append(box)
  const root = createRoot(box)
  const render = () =>
    act(async () =>
      root.render(
        createElement(ui[name], name === "AppSummary" ? { owner: f.owner, id: "1", kind: "memo", projectId: null } : {}),
      ),
    )
  await render()
  t.after(async () => {
    await act(async () => root.unmount())
    box.remove()
  })
  const click = async (text: string) => {
    const button = [...box.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === text)
    assert.ok(button, "Missing " + text + " in " + box.textContent)
    await act(async () => button.click())
  }
  const input = async (label: string, value: string) => {
    const field = box.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)
    assert.ok(field, label)
    await act(async () => {
      const proto = field.tagName === "SELECT" ? win.HTMLSelectElement.prototype : win.HTMLInputElement.prototype
      Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(field, value)
      field.dispatchEvent(new win.Event(field.tagName === "SELECT" ? "change" : "input", { bubbles: true }))
    })
  }
  return { box, f, calls, saved, click, input, render }
}

test("app assistant consent needs explicit confirmation", async (t) => {
  const { box, click, calls } = await mount(t, "AppAISettings", false)
  await click("オンにする")
  assert.match(box.textContent!, /保護/)
  assert.match(box.textContent!, /学習/)
  assert.ok(!calls.includes("configure"))
  await click("同意してオンにする")
  await click("オフにする")
  assert.equal(calls.filter((n) => n === "configure").length, 2)
})

test("one-line entry is editable before explicit save, with no inference when disabled", async (t) => {
  const { click, input, saved, calls } = await mount(t, "TaskAssistant", false)
  await click("一行で追加")
  await input("タスクを一行で入力", "金曜までに LP 直す #ReNote !高")
  await click("内容を確認")
  await input("タイトル", "LPを直す")
  await input("優先度", "中")
  await input("期日", "2027-01-05")
  assert.deepEqual(saved, [])
  await click("タスクを追加")
  assert.equal(saved.length, 1)
  assert.equal(saved[0][1], "test-owner")
  assert.deepEqual(
    {
      ...(saved[0][0] as object),
      title: "LPを直す",
      project_id: "2",
      labels: ["優先度：中"],
      scheduled_at: "2027-01-05T23:59:00+09:00",
    },
    saved[0][0],
  )
  assert.ok(!calls.includes("parse"))
})

test("assistant keeps manual review when inference fails and clears suggestions on invalidation", async (t) => {
  const { f, click, box, input, saved } = await mount(t, "TaskAssistant")
  await click("一行で追加")
  await input("タスクを一行で入力", "急ぎで直す")
  await click("内容を確認")
  f.mode = "failed"
  await click("AIで候補を補う")
  assert.match(box.textContent!, /手動/)
  assert.doesNotMatch(box.textContent!, /private-error/)
  f.mode = "ok"
  await click("AIで候補を補う")
  assert.equal(box.querySelector<HTMLSelectElement>('[aria-label="優先度"]')?.value, "高")
  await click("次のタスクを提案")
  assert.match(box.textContent!, /今日が期限/)
  assert.match(box.querySelector("a")!.getAttribute("href")!, /tasks\/3/)
  assert.deepEqual(saved, [])
  await act(async () => ui.invalidateAssistant())
  assert.doesNotMatch(box.textContent!, /資料を直す/)
})

for (const mode of ["ok", "empty", "failed", "pending", "changed", "offline", "owner"])
  test("summary with private state " + mode, async (t) => {
    const { box, click, calls, f, render } = await mount(t, "AppSummary")
    assert.ok(!calls.includes("summary"))
    f.mode = mode
    f.valid = mode !== "changed"
    if (mode === "offline") await act(async () => win.dispatchEvent(new win.Event("offline")))
    else await click("要点を確認")
    if (mode === "ok" || mode === "owner") {
      assert.match(box.textContent!, /確認済みの抜粋/)
      if (mode === "owner") {
        f.owner = "other"
        await render()
      } else await act(async () => win.dispatchEvent(new win.Event("pagehide")))
    } else if (mode === "pending") {
      assert.match(box.textContent!, /確認中/)
      await act(async () => ui.invalidateAssistant())
      await act(async () => f.release())
    } else if (mode === "empty") assert.match(box.textContent!, /ありません/)
    else if (mode === "offline") assert.ok(!calls.includes("summary"))
    else assert.match(box.textContent!, /確認できません/)
    assert.doesNotMatch(box.textContent!, /確認済みの抜粋|private-error/)
  })

test("assistant drops a pending parse on consent revocation without writing a task", async (t) => {
  const { f, input, click, box, saved } = await mount(t, "TaskAssistant")
  await click("一行で追加")
  await input("タスクを一行で入力", "急ぎで見直す")
  await click("内容を確認")
  f.mode = "pending"
  await click("AIで候補を補う")
  f.enabled = false
  await act(async () => ui.invalidateAssistant())
  await act(async () => f.release())
  assert.doesNotMatch(box.textContent!, /候補を反映|候補を補う|次のタスク/)
  assert.deepEqual(saved, [])
})

test("assistant never starts a summary when consent is off and discards a visible one on lock", async (t) => {
  const { box, calls, click, f } = await mount(t, "AppSummary", false)
  assert.doesNotMatch(box.textContent!, /要点を確認/)
  assert.deepEqual(calls, ["settings"])
  f.enabled = true
  await act(async () => ui.invalidateAssistant())
  await click("要点を確認")
  assert.match(box.textContent!, /確認済みの抜粋/)
  await act(async () => {
    win.document.body.setAttribute("data-lock-covered", "true")
    await new Promise((resolve) => setTimeout(resolve, 5))
  })
  assert.equal(box.textContent, "")
  await act(async () => {
    win.document.body.removeAttribute("data-lock-covered")
    await new Promise((resolve) => setTimeout(resolve, 5))
  })
  assert.doesNotMatch(box.textContent!, /確認済みの抜粋/)
  assert.equal(calls.filter((action) => action === "summary").length, 1)
})
