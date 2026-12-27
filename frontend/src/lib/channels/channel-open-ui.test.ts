import assert from "node:assert/strict"
import { after, test, type TestContext } from "node:test"
import { createRequire } from "node:module"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

const frontend = fileURLToPath(new URL("../../../", import.meta.url))
const req = createRequire(join(frontend, "package.json"))
const { build, stop } = req("esbuild")
const { Window } = req("happy-dom")
const directory = mkdtempSync(join(tmpdir(), "renote-channel-open-"))
const outfile = join(directory, "fixture.cjs")
const mocks = {
  "next/link": "import React from 'react';export default function Link({children,href,...props}){return React.createElement('a',{...props,href},children)}",
  "next/navigation": "export const useRouter=()=>globalThis.__channelUI.router;export const useParams=()=>globalThis.__channelUI.params;export const useSearchParams=()=>globalThis.__channelUI.search",
  "@/lib/api/client": `
    export class ApiException extends Error {
      constructor(status, error) { super(error.message); this.status = status; this.error = error }
    }
    export const apiFetch = (...args) => globalThis.__channelUI.fetch(...args)
    export const apiFetchForOwner = (path, owner, init) => globalThis.__channelUI.fetch(path, init)
    export const readFreshBrowserSessionUserId = async () => "owner"
    export const readPersistedBrowserSessionUserId = readFreshBrowserSessionUserId
    export const isSessionMismatchError = () => false
  `,
  "@/components/common/ConfirmDialogProvider": "export const useConfirmDialog=()=>globalThis.__channelUI.confirm",
}

await build({
  absWorkingDir: frontend, outfile, platform: "node", format: "cjs", bundle: true, logLevel: "silent",
  stdin: {
    contents: `
      export { act, createElement } from "react"
      export { createRoot } from "react-dom/client"
      export { ChannelForm } from "./src/components/channels/ChannelForm"
      export { ChannelCreateClient } from "./src/components/channels/ChannelCreateClient"
      export { ChannelEditClient } from "./src/components/channels/ChannelEditClient"
      export { ChannelListClient } from "./src/components/channels/ChannelListClient"
      export { ChannelDetailClient } from "./src/components/channels/ChannelDetailClient"
      export { ChannelFocusClient } from "./src/components/channels/ChannelFocusClient"
      export { ChannelInviteShareRow } from "./src/components/channels/ChannelInviteShareRow"
      export { hasPopStateGuard } from "@/lib/navigation/history-guard"
      export { ApiException } from "@/lib/api/client"
    `,
    resolveDir: frontend,
    loader: "tsx",
  },
  plugins: [{
    name: "channel-open-boundaries",
    setup(bundle) {
      bundle.onResolve({ filter: /^(?:react|react-dom)(?:\/.*)?$/ }, args => ({ path: req.resolve(args.path), external: true }))
      bundle.onResolve({ filter: /.*/ }, args => Object.hasOwn(mocks, args.path) ? { path: args.path, namespace: "mock" } : undefined)
      bundle.onLoad({ filter: /.*/, namespace: "mock" }, args => ({ contents: mocks[args.path], loader: "js", resolveDir: frontend }))
    },
  }],
})

const win = new Window({ url: "https://app.example/channels", width: 375 })
for (const name of ["document", "navigator", "HTMLElement", "Element", "Node", "Event", "MouseEvent"]) {
  Object.defineProperty(globalThis, name, { configurable: true, value: win[name] })
}
Object.defineProperty(globalThis, "window", { configurable: true, value: win })
globalThis.IS_REACT_ACT_ENVIRONMENT = true
const {
  act, createElement, createRoot, ChannelForm, ChannelCreateClient, ChannelEditClient,
  ChannelListClient, ChannelDetailClient, ChannelFocusClient, ChannelInviteShareRow, ApiException, hasPopStateGuard,
} = createRequire(import.meta.url)(outfile)
after(() => { stop(); win.happyDOM.close(); rmSync(directory, { recursive: true, force: true }) })

const owner = { id: "1", username: "owner", display_name: "オーナー", initials: "OW" }
const member = { id: "2", username: "peer", display_name: "仲間", initials: "PE" }
const owned = {
  id: 5, name: "朝の執筆", slug: "morning", description: "毎日書く", color: "indigo",
  visibility: "invite_only", pinned: true, position: 0, memo_count: 0, member_count: 1,
  current_user_role: "owner", owner, created_at: "2026-12-01T00:00:00Z", updated_at: "2026-12-01T00:00:00Z",
}
const joined = { ...owned, id: 6, name: "週次レビュー", slug: "weekly", current_user_role: "member", member_count: 2 }
const openChannel = {
  name: "公開の朝会", slug: "open-standup", description: "一緒に始める", color: "sky",
  owner_name: "別の人", member_count: 3,
}

function fixture(t: TestContext, setup: (state: ChannelFixture) => void = () => {}) {
  const state: ChannelFixture = {
    params: { slug: "morning" },
    search: new URLSearchParams(),
    pushes: [] as string[],
    calls: [] as { path: string; init?: RequestInit }[],
    confirm: async () => true,
    confirmations: [] as { title: string; description: string; confirmLabel?: string; tone?: string }[],
    channels: [owned],
    open: { data: [openChannel], meta: { total: 1, page: 1, per_page: 20 } },
    channel: owned,
    members: [{ id: 1, role: "owner", user: owner }],
    joinStatus: 200,
    router: {
      push: (href: string) => { state.pushes.push(href) },
      replace: (href: string) => { state.pushes.push(href) },
    },
    fetch: async (path: string, init?: RequestInit) => {
      state.calls.push({ path, init })
      const method = init?.method ?? "GET"
      if (path.startsWith("/api/v1/channels?") && method === "GET") return { data: state.channels }
      if (path.startsWith("/api/v1/open-channels?") && method === "GET") {
        if (state.open instanceof Error) throw state.open
        return state.open
      }
      if (path === "/api/v1/channels" && method === "POST") {
        const body = JSON.parse(String(init?.body)) as { channel: { visibility: string; name: string } }
        return { data: { ...owned, name: body.channel.name, slug: "created", visibility: body.channel.visibility } }
      }
      if (path === `/api/v1/channels/${state.channel.slug}` && method === "GET") return { data: state.channel }
      if (path === `/api/v1/channels/${state.channel.slug}` && method === "PATCH") {
        const body = JSON.parse(String(init?.body)) as { channel: { visibility: string } }
        state.channel = { ...state.channel, ...body.channel }
        return { data: state.channel }
      }
      if (path === `/api/v1/channels/${state.channel.slug}/memos`) return { data: [], meta: { total: 0, page: 1, per_page: 20 } }
      if (path === `/api/v1/channels/${state.channel.slug}/members`) return { data: state.members }
      if (path === `/api/v1/channels/${state.channel.slug}/focus_logs`) return { data: [] }
      if (path.startsWith("/api/v1/focus_sessions")) return { active_members: [], active_session: null }
      if (path === `/api/v1/open-channels/${openChannel.slug}/join` && method === "POST") {
        if (state.joinStatus === 404) throw new ApiException(404, { code: "not_found", message: "Channel not found" })
        return { channel: { slug: openChannel.slug, name: openChannel.name }, already_member: false }
      }
      if (path === `/api/v1/channels/${state.channel.slug}/membership` && method === "DELETE") return undefined
      throw new Error(`unexpected ${method} ${path}`)
    },
  }
  setup(state)
  state.confirm = async (options) => {
    state.confirmations.push(options)
    return state.confirmResult ?? true
  }
  globalThis.__channelUI = state
  const container = document.createElement("div")
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await act(() => root.unmount()); container.remove() })
  const button = (name: string) => [...container.querySelectorAll("button")].find(
    (element) => (element.getAttribute("aria-label") || element.textContent.trim()) === name,
  )
  return {
    state, container,
    text: () => container.textContent ?? "",
    async render(component: unknown, props?: object) {
      await act(async () => root.render(createElement(component, props)))
    },
    async click(name: string) {
      const target = button(name)
      assert.ok(target && !target.disabled, `Expected an enabled button: ${name}`)
      await act(async () => target.click())
    },
    async choose(label: string) {
      const input = [...container.querySelectorAll('input[type="radio"]')].find((element) => element.parentElement?.textContent?.includes(label))
      assert.ok(input, label)
      await act(async () => input.click())
    },
    async typeName(value: string, selector = "input:not([type])") {
      const input = container.querySelector(selector) as HTMLInputElement
      await act(() => {
        Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, "value")!.set!.call(input, value)
        input.dispatchEvent(new win.Event("input", { bubbles: true }))
      })
    },
    async submit() {
      const form = container.querySelector("form")
      assert.ok(form)
      await act(async () => form.dispatchEvent(new win.Event("submit", { bubbles: true, cancelable: true })))
    },
  }
}

type ChannelFixture = {
  params: { slug: string }
  search: URLSearchParams
  pushes: string[]
  calls: { path: string; init?: RequestInit }[]
  confirm: (options: { title: string; description: string; confirmLabel?: string; tone?: string }) => Promise<boolean>
  confirmResult?: boolean
  confirmations: { title: string; description: string; confirmLabel?: string; tone?: string }[]
  channels: typeof owned[]
  open: { data: typeof openChannel[]; meta: { total: number; page: number; per_page: number } } | Error
  channel: typeof owned
  members: { id: number; role: string; user: typeof owner }[]
  joinStatus: number
  router: { push: (href: string) => void; replace: (href: string) => void }
  fetch: (path: string, init?: RequestInit) => Promise<unknown>
}

test("create starts invite-only and can save an open channel", async (t) => {
  const ui = fixture(t)
  await ui.render(ChannelCreateClient)
  const invite = ui.container.querySelector('input[value="invite_only"]') as HTMLInputElement
  const open = ui.container.querySelector('input[value="open"]') as HTMLInputElement
  assert.equal(invite.checked, true)
  assert.equal(open.checked, false)
  assert.match(ui.text(), /参加方法はあとから変更できます/)
  await ui.typeName("公開の朝会")
  await ui.choose("オープン")
  await ui.submit()
  const created = ui.state.calls.find((call) => call.path === "/api/v1/channels" && call.init?.method === "POST")
  assert.ok(created)
  assert.equal(JSON.parse(String(created.init?.body)).channel.visibility, "open")
  assert.equal(ui.state.pushes.at(-1), "/channels/created?created=1")
})

test("opening an invite-only channel asks first and cancel keeps the form", async (t) => {
  const ui = fixture(t, (state) => { state.confirmResult = false })
  await ui.render(ChannelEditClient)
  await ui.choose("オープン")
  await ui.submit()
  assert.equal(ui.state.confirmations[0]?.title, "オープンにしますか？")
  assert.equal(ui.state.confirmations[0]?.tone, "default")
  assert.match(ui.state.confirmations[0]?.description ?? "", /これまでの投稿/)
  assert.equal(ui.state.calls.some((call) => call.init?.method === "PATCH"), false)
  assert.equal((ui.container.querySelector('input[value="open"]') as HTMLInputElement).checked, true)
  assert.equal(ui.state.pushes.length, 0)
})

test("confirming the open change saves visibility", async (t) => {
  const ui = fixture(t)
  await ui.render(ChannelEditClient)
  await ui.choose("オープン")
  await ui.submit()
  const saved = ui.state.calls.find((call) => call.init?.method === "PATCH")
  assert.ok(saved)
  assert.equal(JSON.parse(String(saved.init?.body)).channel.visibility, "open")
  assert.equal(ui.state.pushes.at(-1), "/channels/morning")
})

test("the channel list shows joinable open channels on empty and joined screens", async (t) => {
  const empty = fixture(t, (state) => { state.channels = [] })
  await empty.render(ChannelListClient)
  assert.match(empty.text(), /オープンなChannel/)
  assert.match(empty.text(), /公開の朝会/)
  await empty.click("参加")
  assert.equal(empty.state.pushes.at(-1), "/channels/open-standup")

  const listed = fixture(t)
  await listed.render(ChannelListClient)
  assert.match(listed.text(), /参加中のChannel/)
  assert.match(listed.text(), /公開の朝会/)
})

test("a closed open channel says it can no longer be joined", async (t) => {
  const ui = fixture(t, (state) => { state.joinStatus = 404 })
  await ui.render(ChannelListClient)
  await ui.click("参加")
  assert.match(ui.text(), /このChannelは参加できなくなりました/)
  assert.doesNotMatch(ui.text(), /公開の朝会/)
})

test("members can leave and owners cannot", async (t) => {
  const memberView = fixture(t, (state) => {
    state.channel = joined
    state.params = { slug: "weekly" }
    state.members = [{ id: 1, role: "owner", user: owner }, { id: 2, role: "member", user: member }]
  })
  await memberView.render(ChannelDetailClient)
  await memberView.click("退出する")
  assert.equal(memberView.state.confirmations[0]?.confirmLabel, "退出する")
  assert.match(memberView.state.confirmations[0]?.description ?? "", /投稿はChannelに残ります/)
  assert.ok(memberView.state.calls.some((call) => call.path === "/api/v1/channels/weekly/membership" && call.init?.method === "DELETE"))
  assert.equal(memberView.state.pushes.at(-1), "/channels")

  const ownerView = fixture(t)
  await ownerView.render(ChannelDetailClient)
  assert.equal(ownerView.container.querySelector("button") && [...ownerView.container.querySelectorAll("button")].some((button) => button.textContent.trim() === "退出する"), false)
})

test("member search shows selectable candidates just below the field without browser history", async (t) => {
  const ui = fixture(t, state => {
    const fallback = state.fetch
    state.fetch = async (path, init) => {
      if (path === "/api/v1/people/search?q=pe") return { results: [owner, member] }
      if (path.endsWith("/members") && init?.method === "POST") {
        assert.deepEqual(JSON.parse(String(init.body)), { username: member.username })
        return { data: { id: 2, role: "member", user: member } }
      }
      return fallback(path, init)
    }
  })
  await ui.render(ChannelDetailClient)
  const input = ui.container.querySelector<HTMLInputElement>("#channel-member-search")
  assert.ok(input)
  assert.equal(input.type, "search")
  assert.equal(input.autocomplete, "off")
  const field = input.closest("label")
  assert.ok(field)
  input.focus()
  await ui.typeName("pe", "#channel-member-search")
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 300)) })
  const results = field.nextElementSibling
  assert.equal(results?.getAttribute("aria-label"), "メンバー候補")
  assert.equal(results?.querySelectorAll("button").length, 1)
  const candidate = results?.querySelector("button")
  assert.ok(candidate)
  assert.match(candidate.textContent ?? "", /仲間@peer/)
  assert.equal(document.activeElement, input)
  await act(async () => candidate.click())
  assert.equal(input.value, "")
  assert.equal(field.nextElementSibling, null)
  assert.match(ui.text(), /仲間@peer/)
})

test("open invite copy no longer says discovery is closed", async (t) => {
  const ui = fixture(t)
  await ui.render(ChannelInviteShareRow, { slug: "morning", visibility: "open" })
  assert.match(ui.text(), /一覧からも見つけられます/)
  assert.doesNotMatch(ui.text(), /公開の探索はしません/)
})

test("the create form keeps invite-only when the owner does not change it", async (t) => {
  const ui = fixture(t)
  await ui.render(ChannelForm, { mode: "create", submitLabel: "Channelを作成", onSubmit: async () => {} })
  assert.equal((ui.container.querySelector('input[value="invite_only"]') as HTMLInputElement).checked, true)
})

test("the work room starts with an optional declaration and confirms hiding only the chosen log", async (t) => {
  const ui = fixture(t, state => {
    const fallback = state.fetch
    state.fetch = async (path, init) => {
      if (path.endsWith("/focus_logs")) return { data: [
        { id: "7", user: owner, duration_seconds: 1500, intention: "<em>下書き</em>", completion_note: "初稿完成", ended_at: owned.created_at, can_delete: true },
        { id: "8", user: member, duration_seconds: 900, intention: "読書", ended_at: owned.created_at, can_delete: false },
      ] }
      if (path.endsWith("/focus_logs/7") || path === "/api/v1/focus_sessions") {
        state.calls.push({ path, init })
        return { data: {} }
      }
      return fallback(path, init)
    }
  })
  await ui.render(ChannelDetailClient)
  assert.match(ui.text(), /25分集中完了：<em>下書き<\/em>初稿完成/)
  assert.equal(ui.container.querySelectorAll('[aria-label="完了ログを削除"]').length, 1)
  await ui.click("完了ログを削除")
  assert.equal(ui.state.confirmations[0]?.confirmLabel, "削除")
  assert.ok(ui.state.calls.some(call => call.init?.method === "DELETE" && call.path.endsWith("/focus_logs/7")))
  assert.doesNotMatch(ui.text(), /初稿完成/)
  assert.match(ui.text(), /15分集中完了：読書/)
  await ui.typeName("推敲")
  await ui.click("15分")
  await ui.click("宣言して始める")
  const start = ui.state.calls.find(call => call.path === "/api/v1/focus_sessions")
  assert.deepEqual(JSON.parse(String(start?.init?.body)), { channel_id: 5, planned_seconds: 900, intention: "推敲" })
  assert.equal(ui.state.pushes.at(-1), "/channels/morning/focus")
})

test("a full timer waits for confirmation before a break and sends the optional note", async (t) => {
  const ui = fixture(t, state => {
    const fallback = state.fetch
    state.fetch = async (path, init) => {
      if (path.startsWith("/api/v1/focus_sessions?")) {
        const session = { id: "2", channel: owned, planned_seconds: 300, elapsed_seconds: 305, status: "running", intention: "復習" }
        return { active_session: session, active_members: [{ ...session, user: member, intention: "執筆" }] }
      }
      if (path.endsWith("/complete")) {
        state.calls.push({ path, init })
        return { data: {} }
      }
      return fallback(path, init)
    }
  })
  await ui.render(ChannelFocusClient)
  assert.match(ui.text(), /今日の宣言復習/)
  assert.match(ui.text(), /延長中執筆/)
  assert.equal(hasPopStateGuard(), true)
  await ui.click("休憩を始める")
  assert.equal(hasPopStateGuard(), true)
  assert.match(ui.text(), /完了メモ/)
  assert.ok(!ui.state.calls.some(call => call.path.endsWith("/complete")))
  await ui.typeName("完了")
  await ui.submit()
  const finish = ui.state.calls.find(call => call.path.endsWith("/2/complete"))
  assert.deepEqual(JSON.parse(String(finish?.init?.body)), { completion_note: "完了" })
  assert.equal(hasPopStateGuard(), false)
})

test("no match never turns a typed name or stale response into a member option", async t => {
  let release!: (value: unknown) => void
  const delayed = new Promise(resolve => { release = resolve })
  const ui = fixture(t, state => {
    const fallback = state.fetch
    state.fetch = async (path, init) => {
      if (path.endsWith("?q=pe")) return delayed
      if (path.endsWith("?q=missing")) return { results: [] }
      return fallback(path, init)
    }
  })
  await ui.render(ChannelDetailClient)
  for (const query of ["pe", "missing"]) {
    await ui.typeName(query, "#channel-member-search")
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 300)) })
  }
  await act(async () => release({ results: [member] }))
  assert.match(ui.text(), /追加できるユーザーが見つかりません/)
  assert.equal(ui.container.querySelector('[aria-label="メンバー候補"]'), null)
  assert.equal(ui.state.calls.some(call => call.init?.method === "POST"), false)
})

test("the daily goal follows the timer without changing this session's duration", async t => {
  const ui = fixture(t, state => {
    const fallback = state.fetch
    let active = false
    const session = { id: "19", channel: owned, elapsed_seconds: 120, planned_seconds: 900, status: "running" }
    state.fetch = async (path, init) => {
      if (path === "/api/v1/focus_sessions" && init?.method === "POST") {
        assert.equal(JSON.parse(String(init.body)).planned_seconds, 900)
        active = true
        return { data: session }
      }
      if (path.startsWith("/api/v1/focus_sessions?")) return { active_session: active ? session : null, active_members: [] }
      if (path.endsWith("/pause")) return { data: { ...session, status: "paused" } }
      if (path.endsWith("/resume")) return { data: session }
      if (path.endsWith("/complete")) { active = false; return { data: session } }
      return fallback(path, init)
    }
  })
  const changeGoal = async (minutes: string) => {
    const select = ui.container.querySelector<HTMLSelectElement>('select[aria-label="今日の集中目標"]')
    assert.ok(select)
    await act(async () => {
      select.value = minutes
      select.dispatchEvent(new win.Event("change", { bubbles: true }))
    })
  }
  await ui.render(ChannelDetailClient)
  await ui.click("15分")
  await changeGoal("60")
  await ui.click("宣言して始める")
  await ui.render(ChannelFocusClient)
  assert.equal(hasPopStateGuard(), true)
  assert.equal(ui.container.querySelector("a, [aria-label='集中のオプション']"), null)
  assert.match(ui.text(), /あと58分/)
  await changeGoal("90")
  await ui.click("集中を増やす")
  assert.match(ui.text(), /今回の集中 15分/)
  assert.match(ui.text(), /あと88分/)
  assert.equal(ui.container.querySelectorAll('[aria-label="集中の操作"]').length, 1)
  await ui.click("一時停止")
  assert.equal(hasPopStateGuard(), true)
  await ui.click("再開")
  ui.state.confirmResult = false
  await ui.click("集中を終える")
  assert.equal(hasPopStateGuard(), true)
  ui.state.confirmResult = true
  await ui.click("集中を終える")
  assert.equal(hasPopStateGuard(), false)
  assert.equal(ui.state.pushes.at(-1), "/channels/morning")
})

for (const retry of [false, true]) {
  test(`a channel post without a returned body reloads only the list (retry=${retry})`, async t => {
    let writes = 0
    let reads = 0
    const ui = fixture(t, state => {
      const fetch = state.fetch
      state.fetch = async (path, init) => {
        if (path === "/api/v1/memos" && init?.method === "POST") {
          writes++
          return { memo: null }
        }
        if (path === "/api/v1/channels/morning/memos" && ++reads > 1) {
          if (retry && reads === 2) throw new Error("list unavailable")
          return { data: [{ id: "42", memo_text: "送った投稿", created_at: owned.created_at }] }
        }
        return fetch(path, init)
      }
    })
    await ui.render(ChannelDetailClient)
    assert.match(ui.text(), /最初の一言/)
    const input = ui.container.querySelector("textarea#channel-note")!
    await act(() => {
      Object.getOwnPropertyDescriptor(win.HTMLTextAreaElement.prototype, "value")!.set!.call(input, "送った投稿")
      input.dispatchEvent(new win.Event("input", { bubbles: true }))
    })
    await ui.click("一言を送る")
    assert.equal(writes, 1)
    assert.doesNotMatch(ui.text(), /最初の一言|一言を送れません/)
    if (retry) {
      assert.match(ui.text(), /送信済み/)
      await ui.click("一覧を再読み込み")
    }
    assert.match(ui.text(), /送った投稿/)
    assert.doesNotMatch(ui.text(), /一覧を再読み込み/)
    assert.equal(reads, retry ? 3 : 2)
    assert.equal(writes, 1)
  })
}
