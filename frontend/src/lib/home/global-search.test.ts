import assert from "node:assert/strict"
import { after, test } from "node:test"
import { createRequire } from "node:module"
import { mkdtempSync, rmSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { fileURLToPath } from "node:url"

const frontend = fileURLToPath(new URL("../../../", import.meta.url))
const req = createRequire(import.meta.url)
const { build, stop } = req("esbuild")
const { Window } = req("happy-dom")
const dir = mkdtempSync(join(tmpdir(), "renote-search-"))
const win = new Window({ url: "https://app.example/dashboard" })
for (const key of ["document", "navigator", "HTMLElement", "HTMLInputElement", "Element", "Node", "Event", "MouseEvent"])
  Object.defineProperty(globalThis, key, { value: win[key], configurable: true })
Object.defineProperty(globalThis, "window", { value: win, configurable: true })
globalThis.IS_REACT_ACT_ENVIRONMENT = true
const mocks = {
  "next/link": `import React from 'react'; export default function Link({prefetch,...props}){return React.createElement("a",props)}`,
  "@/lib/api/client": `
    export const readFreshBrowserSessionUserId = async () => globalThis.searchOwner
    export const apiFetchForOwner = (path, owner, options) => globalThis.fetchSearch(new URL(path, "https://app.example").searchParams, owner, options)
  `,
}
await build({
  absWorkingDir: frontend, outfile: join(dir, "search.cjs"), platform: "node", format: "cjs", bundle: true,
  stdin: { contents: `export {act,createElement} from 'react'; export {createRoot} from 'react-dom/client'; export {GlobalSearch} from './src/components/layout/GlobalSearch'`, resolveDir: frontend, loader: "tsx" },
  plugins: [{ name: "search-fixture", setup(b) {
    b.onResolve({ filter: /^(?:react|react-dom)(?:\/.*)?$/ }, a => ({ path: req.resolve(a.path), external: true }))
    b.onResolve({ filter: /.*/ }, a => Object.hasOwn(mocks, a.path) ? { path: a.path, namespace: "mock" } : undefined)
    b.onLoad({ filter: /.*/, namespace: "mock" }, a => ({ contents: mocks[a.path], loader: "js", resolveDir: frontend }))
  } }],
})
const { act, createElement, createRoot, GlobalSearch } = req(join(dir, "search.cjs"))
after(() => { stop(); win.happyDOM.close(); rmSync(dir, { recursive: true, force: true }) })

async function pressKey(target, key, options = {}) {
  const event = new win.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...options })
  await act(async () => { target.dispatchEvent(event) })
  return event.defaultPrevented
}

async function mountSearch(t) {
  const host = document.createElement("div")
  document.body.append(host)
  const root = createRoot(host)
  t.after(async () => { await act(() => root.unmount()); host.remove() })
  const calls = []
  win.localStorage.clear()
  globalThis.searchOwner = "sample"
  globalThis.fetchSearch = async params => {
    const q = params.get("q")
    calls.push(q)
    return { results: [
      { type: "project", id: "7", title: q + "の計画" },
      { type: "task", id: "4", title: q + "のタスク" },
    ], failed_types: ["document"] }
  }
  await act(async () => root.render(createElement(GlobalSearch)))
  const trigger = host.querySelector('button[aria-label="全体検索を開く"]')
  assert.ok(trigger)
  const dialog = host.querySelector("dialog")
  assert.ok(dialog)
  return { dialog, trigger, calls }
}

async function openSearch(t) {
  const { dialog, trigger, calls } = await mountSearch(t)
  await act(async () => trigger.click())
  assert.equal(dialog.open, true)
  const input = dialog.querySelector("input")
  const type = async value => act(async () => {
    Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, "value").set.call(input, value)
    input.dispatchEvent(new win.Event("input", { bubbles: true }))
  })
  const wait = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 310)) })
  return { dialog, input, calls, type, wait, trigger }
}

test("全体検索は入力前に通信せず、部分失敗でも結果の絞り込みとクリアができる", async t => {
  const { dialog, input, calls, type, wait } = await openSearch(t)
  assert.equal(document.activeElement, input)
  assert.ok(dialog.querySelector('a[href="/tasks"]'))
  await wait()
  assert.deepEqual(calls, [])
  await type("春")
  await type("春号")
  await wait()
  assert.deepEqual(calls, ["春号"])
  assert.match(dialog.textContent, /一部の検索結果/)
  assert.ok(dialog.querySelector('a[href="/projects/7"]'))
  const filter = Array.from(dialog.querySelectorAll("button")).find(el => el.textContent === "タスク")
  assert.ok(filter)
  await act(async () => filter.click())
  assert.equal(dialog.querySelector('a[href="/projects/7"]'), null)
  assert.ok(dialog.querySelector('a[href="/tasks/4"]'))
  assert.deepEqual(calls, ["春号"])
  await act(async () => dialog.querySelector('[aria-label="検索語を消去"]').click())
  assert.equal(input.value, "")
  assert.equal(document.activeElement, input)
  assert.equal(dialog.querySelector('a[href="/tasks/4"]'), null)
})

test("全体検索は矢印キーで移動でき、閉じて開き直すと古い検索を残さない", async t => {
  const { dialog, input, type, trigger, wait } = await openSearch(t)
  await type("次号")
  await wait()
  await pressKey(input, "ArrowDown")
  assert.equal(document.activeElement.getAttribute("href"), "/projects/7")
  await act(async () => dialog.querySelector('[aria-label="検索を閉じる"]').click())
  assert.equal(dialog.open, false)
  await act(async () => trigger.click())
  assert.equal(dialog.querySelector("input").value, "")
  assert.equal(dialog.querySelector('a[href="/projects/7"]'), null)
})

for (const [label, modifier] of [["Ctrl", "ctrlKey"], ["⌘", "metaKey"]]) {
  test(`${label}+K は全体検索を開いて検索欄にフォーカスし、IME変換中は反応しない`, async t => {
    const { dialog } = await mountSearch(t)
    assert.equal(await pressKey(document.body, "k", { [modifier]: true, isComposing: true }), false)
    assert.equal(dialog.open, false)
    assert.equal(await pressKey(document.body, "k", { [modifier]: true }), true)
    assert.equal(dialog.open, true)
    assert.equal(document.activeElement, dialog.querySelector("input"))
  })
}

test("検索欄のEnterは先頭の結果だけを開いて全体検索を閉じる", async t => {
  const { dialog, input, type, wait } = await openSearch(t)
  await type("夏号")
  await wait()
  const opened = []
  dialog.addEventListener("click", event => {
    const link = event.target.closest("a")
    if (!link) return
    event.preventDefault()
    opened.push(link.getAttribute("href"))
  })
  assert.ok(dialog.querySelector('a[href="/tasks/4"]'))
  assert.equal(await pressKey(input, "Enter"), true)
  assert.deepEqual(opened, ["/projects/7"])
  assert.equal(dialog.open, false)
})

test("IME変換中は候補選択・確定・取消のキーで検索結果を操作しない", async t => {
  const { dialog, input, type, wait } = await openSearch(t)
  await type("秋号")
  await wait()
  assert.ok(dialog.querySelector('a[href="/projects/7"]'))
  for (const options of [{ isComposing: true }, { keyCode: 229 }]) {
    for (const key of ["ArrowDown", "ArrowUp", "Enter", "Escape"]) {
      assert.equal(await pressKey(input, key, options), false, key)
      assert.equal(dialog.open, true, key)
      assert.equal(document.activeElement, input, key)
    }
  }
})

test("一覧と検索結果の名称をそろえ、英語の入力でもページを開ける", async t => {
  const { dialog, type, wait } = await openSearch(t)
  const pages = [
    ["Task", "タスク", "/tasks"],
    ["Project", "プロジェクト", "/projects?view=list"],
    ["Document", "ドキュメント", "/documents"],
    ["Memo", "メモ", "/memos"],
  ]
  for (const [, label, href] of pages) {
    assert.equal(dialog.querySelector(`a[href="${href}"]`)?.textContent.trim(), label)
  }
  for (const [english, label, href] of pages) {
    for (const query of [english, label]) {
      await type(query)
      await wait()
      assert.ok(dialog.querySelector(`a[href="${href}"]`)?.textContent.startsWith(label), query)
    }
  }
})


test("投稿ページ候補はフラグで切り替え、ほかの検索候補は保つ", async t => {
  const previous = process.env.NEXT_PUBLIC_POSTS_ENABLED
  t.after(() => {
    if (previous === undefined) delete process.env.NEXT_PUBLIC_POSTS_ENABLED
    else process.env.NEXT_PUBLIC_POSTS_ENABLED = previous
  })
  delete process.env.NEXT_PUBLIC_POSTS_ENABLED
  const { dialog, type, wait } = await openSearch(t)
  const fetch = globalThis.fetchSearch
  const kinds = []
  globalThis.fetchSearch = async params => {
    kinds.push(params.get("document_kind"))
    return fetch(params)
  }
  await type("投稿")
  await wait()
  assert.equal(dialog.querySelector('a[href="/posts"]'), null)
  await type("Task")
  await wait()
  assert.ok(dialog.querySelector('a[href="/tasks"]'))
  process.env.NEXT_PUBLIC_POSTS_ENABLED = "true"
  await type("投稿")
  await wait()
  assert.ok(dialog.querySelector('a[href="/posts"]'))
  assert.deepEqual(kinds, ["knowledge", "knowledge", null])
})

test("古い通信を中止し、日付リンクと一致箇所を安全に表示する", async t => {
  const { dialog, type, wait } = await openSearch(t)
  const requests = []
  let resolveOld
  globalThis.fetchSearch = async (params, owner, { signal }) => {
    requests.push({ params, owner, signal })
    if (requests.length === 1) return new Promise(resolve => { resolveOld = resolve })
    return { results: [
      { type: "event", id: "2", date: "2026-05-04", title: "A+B", snippet: "<img> a+b!" },
      { type: "journal", id: "3", date: "2026-05-03", title: "日記", snippet: "a+B" },
      { type: "memo", id: "5", title: "a+b", snippet: "非表示", protected: true },
    ], failed_types: [] }
  }
  await type("old")
  await wait()
  await type("a+b")
  await wait()
  assert.equal(requests.length, 2)
  assert.equal(requests[0].signal.aborted, true)
  assert.equal(requests[1].owner, "sample")
  assert.equal(requests[1].params.get("q"), "a+b")
  await act(async () => resolveOld({ results: [], failed_types: [] }))
  const event = dialog.querySelector('a[href="/calendar?date=2026-05-04"]')
  assert.deepEqual(Array.from(event.querySelectorAll("mark"), el => el.textContent), ["A+B", "a+b"])
  assert.equal(event.querySelector("img"), null)
  assert.ok(dialog.querySelector('a[href="/journal?date=2026-05-03"] mark'))
  assert.doesNotMatch(dialog.textContent, /非表示/)
  const filters = Array.from(dialog.querySelectorAll('[role="group"] button'))
  assert.equal(filters.length, 8)
  await act(async () => filters.find(el => el.textContent === "ドキュメント").click())
  assert.match(dialog.textContent, /一致する結果はありません/)
  assert.equal(requests.length, 2)
})

test("履歴には開いた語だけを保存し、アカウントを分けて再検索・削除できる", async t => {
  const { dialog, input, type, trigger, wait } = await openSearch(t)
  dialog.addEventListener("click", event => { if (event.target.closest("a")) event.preventDefault() })
  const reopen = () => act(async () => trigger.click())
  const close = () => act(async () => dialog.close())
  for (const term of ["朝", "夜"]) {
    await type(term)
    await wait()
    await pressKey(input, "Enter")
    await reopen()
  }
  // Simulate a delayed close event from the previous dialog session.
  await act(async () => dialog.dispatchEvent(new win.Event("close")))
  assert.match(dialog.textContent, /最近の検索/)
  assert.doesNotMatch(dialog.textContent, /の計画/)
  await close()
  globalThis.searchOwner = "other"
  await reopen()
  assert.doesNotMatch(dialog.textContent, /最近の検索/)
  await close()
  globalThis.searchOwner = "sample"
  await reopen()
  const button = text => Array.from(dialog.querySelectorAll("button")).find(el => el.textContent === text)
  await act(async () => button("朝").click())
  assert.equal(input.value, "朝")
  await act(async () => dialog.querySelector('[aria-label="検索語を消去"]').click())
  await act(async () => dialog.querySelector('[aria-label="朝を履歴から削除"]').click())
  assert.ok(button("夜"))
  assert.ok(!button("朝"))
  await act(async () => button("すべて削除").click())
  assert.doesNotMatch(dialog.textContent, /最近の検索/)
})

test("検索語はアカウントごとに最新8件を保持し、ログアウト時に削除できる", async () => {
  const { readSearchHistory, updateSearchHistory, clearSearchHistory } = await import("./search-history.ts")
  win.localStorage.clear()
  for (let i = 0; i < 10; i++) updateSearchHistory("a", String(i))
  updateSearchHistory("a", " 4 ")
  updateSearchHistory("b", "beta")
  assert.deepEqual(readSearchHistory("a"), ["4","9","8","7","6","5","3","2"])
  clearSearchHistory("a")
  assert.deepEqual(readSearchHistory("a"), [])
  assert.deepEqual(readSearchHistory("b"), ["beta"])
  clearSearchHistory(null)
  assert.deepEqual(readSearchHistory("b"), [])
})
