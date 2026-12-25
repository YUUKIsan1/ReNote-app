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
  "@/lib/api/projects": "export const fetchProjects=({q})=>globalThis.searchProjects(q)",
  "@/lib/api/tasks": "export const fetchTasks=async({q})=>[{id:4,title:q+'のタスク'}]",
  "@/lib/api/memos": "export const fetchMemos=async()=>[]",
  "@/lib/api/documents": "export const fetchDocuments=async()=>{throw Error('unavailable')}",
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
  globalThis.searchProjects = async q => { calls.push(q); return [{ id: 7, name: q + "の計画" }] }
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
})
