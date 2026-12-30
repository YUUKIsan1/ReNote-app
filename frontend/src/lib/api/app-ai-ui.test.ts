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
  define: { "process.env.NEXT_PUBLIC_APP_AI_ENABLED": '"true"', "process.env.NEXT_PUBLIC_AI_USAGE_ENABLED": '"true"' },
  stdin: {
    contents: `export {act,createElement} from "react";export {createRoot} from "react-dom/client";
    export * from "./src/components/assistant/AppAI";export * from "./src/components/assistant/UsageSettings";export * from "./src/components/assistant/TaskAssistant";
    export {createTask as sendTask} from "./src/lib/api/tasks";
    export {flushUserOutbox} from "./src/lib/pwa/outbox-sync";
    export {listOutbox} from "./src/lib/pwa/outbox";
    export {invalidateAssistant} from "./src/lib/api/assistant-events";`,
    resolveDir: frontend,
    loader: "tsx",
  },
  plugins: [
    {
      name: "assistant",
      setup(b) {
        b.onResolve({ filter: /^(?:react|react-dom)(?:\/.*)?$/ }, (a) => ({
          path: req.resolve(a.path),
          external: true,
        }))
        b.onResolve({ filter: /^(@\/lib\/api\/(client|tasks)|@\/components\/sheets\/SheetOwner)$/ }, (a) => ({
          path: a.path,
          namespace: "mock",
        }))
        b.onLoad({ filter: /.*/, namespace: "mock" }, () => ({
          loader: "js",
          contents: `
      export class ApiException extends Error {}
      export const isSessionMismatchError=()=>false
      export const apiFetch=()=>{throw Error("unbound")}
      export const readPersistedBrowserSessionUserId=async()=>globalThis.fixture.owner
      export const SheetOwner=({children})=>globalThis.fixture.owner?children(globalThis.fixture.owner):null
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
  "CustomEvent",
  "MutationObserver",
])
  Object.defineProperty(globalThis, name, { configurable: true, value: name === "window" ? win : win[name] })
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, indexedDB: req("fake-indexeddb").indexedDB })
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

async function mount(t: TestContext, name: string, enabled = true, mode = "ok") {
  const calls: string[] = [],
    saved: unknown[][] = []
  let delivery: Promise<unknown> | undefined
  const f = {
    owner: "test-owner",
    enabled,
    valid: true,
    version: "test-version",
    settingsFail: false,
    settingsPending: false,
    projects: [{ id: "2", name: "ReNote" }],
    projectMode: "ok",
    suggested: [] as (string | null)[],
    keys: [] as string[],
    created: new Map<string, string>(),
    hints: { priority: "高" } as Record<string, string | boolean>,
    mode,
    usageDay: undefined as string | undefined,
    release: () => {},
    async fetch(path: string, owner: string, init: RequestInit) {
      assert.equal(owner, f.owner)
      if (path === "/api/v1/tasks") {
        f.keys.push(new Headers(init.headers).get("Idempotency-Key")!)
        // Simulate a committed task whose HTTP response was lost.
        f.created.set(f.keys.at(-1)!, String(init.body))
        if (f.keys.length === 1) throw new TypeError("Failed to fetch")
        return { task: { id: "5" } }
      }
      assert.equal(path, "/api/v1/app_ai")
      assert.equal(init.cache, "no-store")
      const body = JSON.parse(String(init.body))
      calls.push(body.check ? "check" : body.action)
      if (body.action === "settings" && f.settingsPending)
        await new Promise<void>((resolve) => {
          f.release = resolve
        })
      if (body.action === "settings" && f.settingsFail) throw Error("unavailable")
      if (body.action === "suggest" && !body.check) f.suggested.push(body.projectId)
      if (body.action === "configure") f.enabled = body.enabled
      if (["configure", "settings"].includes(body.action))
        return { version: f.version, enabled: f.enabled, available: true }
      if (body.action === "projects") {
        if (f.projectMode === "pending")
          await new Promise<void>((resolve) => {
            f.release = resolve
          })
        if (f.projectMode === "failed") throw Error("unavailable")
        return f.projects
      }
      if (body.check) {
        if (!f.valid) throw Error("unavailable")
        return { valid: true }
      }
      if (f.mode === "pending")
        await new Promise<void>((resolve) => {
          f.release = resolve
        })
      if (f.mode === "failed") throw Error("private-error")
      if (body.action === "usage") {
        assert.deepEqual(body, { action: "usage" })
        const count = f.mode === "empty" ? 0 : 7
        const totals = { count, input_bytes: count * 5, output_bytes: count, elapsed_ms: count }
        return {
          day: "2026-12-30",
          since: "2026-12-01",
          reset: new Date(Date.now() + 60000).toISOString(),
          items: ["context", "embedding", "quality", "parse", "summary", "suggest", "request"].map((kind) => ({
            kind,
            limit: kind === "summary" ? 5 : 1000,
            today: totals,
            last30: { ...totals, count: count * 2 },
          })),
        }
      }
      if (body.action === "parse") return f.hints
      return {
        items:
          f.mode === "empty"
            ? []
            : body.action === "summary"
              ? ["確認済みの抜粋"]
              : [{ id: "3", title: "資料を直す", reason: "今日が期限" }],
        stamp: "test-stamp",
        usage_limited: f.mode === "limited",
        usage_day: f.usageDay,
        usage_deferred: f.mode === "busy",
      }
    },
    async save(...args: unknown[][]) {
      saved.push(args)
      if (f.mode === "queue") {
        delivery = ui.sendTask(...args)
        return delivery
      }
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
        createElement(
          ui[name],
          name === "AppSummary" ? { owner: f.owner, id: "1", kind: "memo", projectId: null } : {},
        ),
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
    await act(async () => {
      button.click()
      await delivery?.catch(() => {})
    })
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
  const can = (text: string) =>
    [...box.querySelectorAll<HTMLButtonElement>("button")].some((b) => b.textContent?.trim() === text && !b.disabled)
  const value = (label: string) => box.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)?.value
  const connect = (online: boolean) =>
    act(async () => {
      win.dispatchEvent(new win.Event(online ? "online" : "offline"))
    })
  return { box, f, calls, saved, click, input, render, can, value, connect }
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

async function reviewLine(t: TestContext, enabled = true, line = "急ぎで対応") {
  const form = await mount(t, "TaskAssistant", enabled)
  await form.click("一行で追加")
  await form.input("タスクを一行で入力", line)
  await form.click("内容を確認")
  return form
}

for (const mode of ["empty", "failed", "removed"]) {
  test("one-line refresh blocks stale projects and requires reselection after " + mode, async (t) => {
    const { f, click, can, input, saved, value } = await mount(t, "TaskAssistant")
    await input("提案の対象", "2")
    f.projectMode = "pending"
    await click("一行で追加")
    await input("タスクを一行で入力", "金曜までに LP 直す #ReNote !高")
    assert.equal(can("内容を確認"), false)
    assert.equal(can("次のタスクを提案"), false)
    f.projects = mode === "removed" ? [{ id: "3", name: "Other" }] : []
    f.projectMode = mode
    await act(async () => f.release())
    assert.equal(can("次のタスクを提案"), false)
    assert.notEqual(value("提案の対象"), "2")
    if (mode === "failed") {
      assert.equal(can("内容を確認"), false)
      f.projectMode = "ok"
      await click("再読み込み")
    }
    await click("内容を確認")
    assert.equal(can("タスクを追加"), false)
    assert.notEqual(value("プロジェクト"), "2")
    const id = mode === "removed" ? "3" : ""
    await input("提案の対象", id)
    await click("次のタスクを提案")
    assert.deepEqual(f.suggested, [id || null])
    await input("プロジェクト", id)
    await click("タスクを追加")
    assert.equal(saved.length, 1)
    assert.equal((saved[0][0] as { project_id?: string }).project_id, id || undefined)
  })
}

test("one-line queued creation consumes the draft and replays only its original key", async (t) => {
  const { f, box, click, can, value, saved, connect } = await reviewLine(t, false, "明日 提出")
  f.mode = "queue"
  await click("タスクを追加")
  const pending = await ui.listOutbox(f.owner)
  assert.equal(pending.length, 1)
  assert.match(box.textContent!, /送信待ち/)
  assert.equal(value("タスクを一行で入力"), "")
  assert.equal(can("タスクを追加"), false)
  await connect(false)
  await connect(true)
  assert.equal(can("タスクを追加"), false)
  await ui.flushUserOutbox()
  await ui.flushUserOutbox()
  assert.equal(saved.length, 1)
  assert.ok(pending[0].idempotencyKey)
  assert.deepEqual(f.keys, [pending[0].idempotencyKey, pending[0].idempotencyKey])
  assert.deepEqual([...f.created.values()], [pending[0].body])
  assert.deepEqual(await ui.listOutbox(f.owner), [])
})

for (const mode of ["disabled", "new-version", "failed"]) {
  test("one-line delayed candidate rechecks consent before display " + mode, async (t) => {
    const { f, click, value, box, saved } = await reviewLine(t)
    f.mode = "pending"
    await click("AIで候補を補う")
    f.enabled = mode !== "disabled"
    if (mode === "new-version") f.version = "another-version"
    f.settingsFail = mode === "failed"
    await act(async () => f.release())
    assert.equal(value("優先度"), "")
    assert.doesNotMatch(box.textContent!, /候補を反映/)
    assert.equal(value("タイトル"), "急ぎで対応")
    assert.deepEqual(saved, [])
  })
}

test("one-line visible hints expire independently of manual edits", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const { f, click, value, input, saved } = await reviewLine(t, true, "来週中に 急ぎで対応")
  f.hints = { priority: "高", date: "2027-01-07" }
  await click("AIで候補を補う")
  assert.equal(value("期日"), "2027-01-07")
  await input("優先度", "低")
  await input("タイトル", "変更後")
  f.version = "new-version"
  await act(async () => t.mock.timers.tick(12001))
  assert.equal(value("期日"), "")
  assert.equal(value("優先度"), "低")
  assert.equal(value("タイトル"), "変更後")
  assert.deepEqual(saved, [])
})

test("one-line save rechecks visible consent before using a suggestion", async (t) => {
  const { f, click, value, saved } = await reviewLine(t)
  await click("AIで候補を補う")
  assert.equal(value("優先度"), "高")
  f.enabled = false
  await click("タスクを追加")
  assert.equal(value("優先度"), "")
  assert.deepEqual(saved, [])
})

test("one-line reconnect keeps manual edits, invalidates a missing destination and never restores it silently", async (t) => {
  const { f, click, input, connect, value, can, saved } = await reviewLine(t, false, "明日 対応 #ReNote")
  await input("タイトル", "手動で変更")
  await input("優先度", "中")
  await input("期日", "2027-01-07")
  await connect(false)
  assert.equal(value("タイトル"), "手動で変更")
  assert.equal(can("タスクを追加"), false)
  f.projects = []
  await connect(true)
  assert.equal(value("タスクを一行で入力"), "明日 対応 #ReNote")
  assert.equal(value("期日"), "2027-01-07")
  assert.equal(value("優先度"), "中")
  assert.equal(can("タスクを追加"), false)
  await connect(false)
  f.projects = [{ id: "2", name: "ReNote" }]
  await connect(true)
  assert.notEqual(value("プロジェクト"), "2")
  assert.equal(can("タスクを追加"), false)
  await input("プロジェクト", "")
  await click("タスクを追加")
  assert.equal(saved.length, 1)
  assert.equal((saved[0][0] as { project_id?: string }).project_id, undefined)
})

for (const mode of ["lock", "logout", "owner"]) {
  test("one-line manual input only survives connection changes for the current owner " + mode, async (t) => {
    const { f, click, input, connect, value, render } = await reviewLine(t, false, "下書き")
    await input("タイトル", "本人の手入力")
    await input("プロジェクト", "2")
    await connect(false)
    await connect(true)
    assert.equal(value("タイトル"), "本人の手入力")
    assert.equal(value("プロジェクト"), "2")
    if (mode === "lock") {
      for (const locked of [true, false])
        await act(async () => {
          win.document.body.toggleAttribute("data-lock-covered", locked)
          await new Promise((resolve) => setTimeout(resolve, 5))
        })
    } else {
      f.owner = mode === "logout" ? "" : "other"
      await render()
      f.owner = "test-owner"
      await render()
    }
    await click("一行で追加")
    assert.equal(value("タスクを一行で入力"), "")
    assert.equal(value("タイトル"), undefined)
  })
}

test("one-line unavailable verification never leaves a displayed candidate indefinitely", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const { f, input, click, value } = await reviewLine(t)
  await click("AIで候補を補う")
  assert.equal(value("優先度"), "高")
  await input("タイトル", "手動で修正")
  f.settingsPending = true
  await act(async () => t.mock.timers.tick(60001))
  assert.equal(value("優先度"), "")
  assert.equal(value("タイトル"), "手動で修正")
  await act(async () => f.release())
  assert.equal(value("優先度"), "")
})

test("one-line closing the editor while verifying consent cancels an unsent creation", async (t) => {
  const { f, click, saved } = await reviewLine(t)
  await click("AIで候補を補う")
  f.settingsPending = true
  await click("タスクを追加")
  await click("入力を閉じる")
  await act(async () => f.release())
  assert.deepEqual(saved, [])
})

test("one-line refresh discards inferred projects while preserving manual fields", async (t) => {
  const { f, click, input, value, can } = await reviewLine(t, true, "急ぎで ReNoteプロジェクトの見直し")
  f.hints = { projectId: "2", priority: "高" }
  await click("AIで候補を補う")
  assert.equal(value("プロジェクト"), "2")
  await input("優先度", "中")
  await input("タイトル", "変更")
  f.projects = []
  await act(async () => ui.invalidateAssistant())
  assert.equal(value("優先度"), "中")
  assert.equal(value("タイトル"), "変更")
  assert.notEqual(value("プロジェクト"), "2")
  assert.equal(can("タスクを追加"), false)
})

for (const mode of ["ok", "empty", "pending", "failed", "offline", "owner", "lock"]) {
  test("daily usage settings " + mode, async (t) => {
    const { box, f, calls, click, render, connect } = await mount(t, "UsageSettings", false, mode)
    if (mode === "pending") {
      assert.match(box.textContent!, /確認中|取得中|読み込/)
      await act(async () => f.release())
    }
    if (mode === "failed") {
      assert.match(box.textContent!, /できません/)
      assert.doesNotMatch(box.textContent!, /private-error/)
      f.mode = "ok"
      await click("再読み込み")
    }
    assert.match(box.textContent!, /今日/)
    assert.match(box.textContent!, /30日/)
    if (mode === "empty") {
      assert.match(box.textContent!, /利用はありません/)
      return
    }
    for (const label of ["文脈パック", "埋め込み", "品質", "一行入力", "要約", "提案", "依頼"])
      assert.ok(box.textContent!.includes(label))
    assert.match(box.textContent!, /7回/)
    assert.match(box.textContent!, /14回/)
    assert.match(box.textContent!, /今日の上限に達したため簡易版で動いています/)
    assert.ok(calls.every((x) => x === "usage"))
    if (mode === "offline") {
      await connect(false)
      assert.match(box.textContent!, /オフライン/)
      assert.doesNotMatch(box.textContent!, /14回/)
      await connect(true)
      assert.match(box.textContent!, /14回/)
    }
    if (mode === "owner") {
      f.owner = "other"
      f.mode = "empty"
      await render()
      assert.doesNotMatch(box.textContent!, /14回/)
    }
    if (mode === "lock") {
      await act(async () => {
        win.document.body.setAttribute("data-lock-covered", "true")
        await new Promise((resolve) => setTimeout(resolve, 5))
      })
      assert.doesNotMatch(box.textContent!, /14回/)
      await act(async () => {
        win.document.body.removeAttribute("data-lock-covered")
        await new Promise((resolve) => setTimeout(resolve, 5))
      })
    }
  })
}

test("daily usage warns on simplified suggestions and keeps manual editing available", async (t) => {
  const { f, box, input, click, saved } = await reviewLine(t)
  f.hints = { usage_limited: true }
  await click("AIで候補を補う")
  assert.match(box.textContent!, /今日の上限に達したため簡易版で動いています/)
  await input("優先度", "中")
  await click("タスクを追加")
  assert.equal(saved.length, 1)
  f.mode = "limited"
  await click("次のタスクを提案")
  assert.match(box.textContent!, /今日の上限に達したため簡易版で動いています/)
  assert.match(box.textContent!, /資料を直す/)
})

test("daily usage refreshes at the server reset even while the settings panel stays open", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.parse("2026-12-30T14:59:00Z") })
  const { box, calls, f } = await mount(t, "UsageSettings", false)
  assert.match(box.textContent!, /14回/)
  f.mode = "empty"
  await act(async () => t.mock.timers.tick(59999))
  assert.equal(calls.length, 1)
  await act(async () => t.mock.timers.tick(1))
  assert.deepEqual(calls, ["usage", "usage"])
  assert.match(box.textContent!, /利用はありません/)
  assert.doesNotMatch(box.textContent!, /14回/)
})

test("daily usage rejects a late response after the active user changes", async (t) => {
  const { box, f, render } = await mount(t, "UsageSettings", false, "pending")
  f.owner = "other"
  f.mode = "empty"
  await render()
  assert.match(box.textContent!, /利用はありません/)
  f.mode = "ok"
  await act(async () => f.release())
  assert.doesNotMatch(box.textContent!, /14回/)
})

test("daily usage temporarily busy keeps manual editing without a daily limit warning", async (t) => {
  const { f, box, input, click, saved } = await reviewLine(t)
  f.hints = { usage_deferred: true }
  await click("AIで候補を補う")
  assert.match(box.textContent!, /一時的に簡易版/)
  assert.doesNotMatch(box.textContent!, /今日の上限/)
  await input("優先度", "中")
  await click("タスクを追加")
  assert.equal(saved.length, 1)
  f.mode = "busy"
  await click("次のタスクを提案")
  assert.match(box.textContent!, /一時的に簡易版/)
  assert.doesNotMatch(box.textContent!, /今日の上限/)
  assert.match(box.textContent!, /資料を直す/)
})

const midnight = Date.parse("2026-12-30T15:00:00Z")
for (const kind of ["parse", "summary", "suggest"]) {
  for (const change of ["midnight", "resume", "late", "owner"]) {
    test("daily usage notice " + kind + " " + change, async (t) => {
      t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: midnight - 1000 })
      const parse = kind === "parse"
      const summary = kind === "summary"
      const form = parse ? await reviewLine(t) : await mount(t, summary ? "AppSummary" : "TaskAssistant")
      const { box, click, calls, f, input, value, saved, render } = form
      const notice = /今日の上限/
      const result = summary ? /確認済みの抜粋/ : /資料を直す/
      const expectContent = () => {
        if (parse) {
          assert.equal(value("タイトル"), "自分で修正")
          assert.equal(value("優先度"), "中")
        } else assert.match(box.textContent!, result)
      }
      f.usageDay = "2026-12-30"
      f.hints = { usage_limited: true, usage_day: f.usageDay }
      f.mode = change === "late" ? "pending" : "limited"
      if (parse) await input("タイトル", "自分で修正")
      await click(parse ? "AIで候補を補う" : summary ? "要点を確認" : "次のタスクを提案")
      if (change === "late") {
        t.mock.timers.setTime(midnight)
        f.mode = "limited"
        await act(async () => f.release())
      }
      if (parse) await input("優先度", "中")
      expectContent()
      if (change !== "late") {
        await render()
        await act(async () => win.dispatchEvent(new win.Event("focus")))
        assert.match(box.textContent!, notice)
        if (change === "owner") {
          f.owner = "other"
          await render()
          assert.equal(value("タイトル"), undefined)
          assert.doesNotMatch(box.textContent!, result)
        } else if (change === "midnight") {
          await act(async () => t.mock.timers.tick(1000))
        } else {
          t.mock.timers.setTime(midnight)
          await act(async () => win.dispatchEvent(new win.Event("pageshow")))
        }
      }
      assert.doesNotMatch(box.textContent!, notice)
      if (change !== "owner") expectContent()
      assert.equal(calls.filter((x) => x === kind).length, 1)
      assert.deepEqual(saved, [])
    })
  }
}

for (const boundary of ["hidden", "bfcache"]) {
  test("daily usage notice and editor are cleared on " + boundary, async (t) => {
    const { box, f, input, click, value } = await reviewLine(t)
    f.hints = { usage_limited: true }
    await click("AIで候補を補う")
    await input("タイトル", "以前の編集内容")
    assert.match(box.textContent!, /今日の上限/)
    if (boundary === "hidden") {
      for (const hidden of [true, false]) {
        Object.defineProperty(win.document, "hidden", { configurable: true, value: hidden })
        await act(async () => win.document.dispatchEvent(new win.Event("visibilitychange")))
      }
      Reflect.deleteProperty(win.document, "hidden")
    } else {
      const event = Object.assign(new win.Event("pageshow"), { persisted: true })
      await act(async () => win.dispatchEvent(event))
    }
    assert.doesNotMatch(box.textContent!, /今日の上限/)
    await click("一行で追加")
    assert.equal(value("タスクを一行で入力"), "")
    assert.equal(value("タイトル"), undefined)
  })
}
