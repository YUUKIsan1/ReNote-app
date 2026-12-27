import assert from "node:assert/strict"
import { after, test } from "node:test"
import { createRequire } from "node:module"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { reviewBlocks, reviewBlockId } from "./review-blocks.ts"

const frontend = fileURLToPath(new URL("../../../", import.meta.url)),
  req = createRequire(join(frontend, "package.json"))
const { build, stop } = req("esbuild"),
  { Window } = req("happy-dom"),
  dir = mkdtempSync(join(tmpdir(), "renote-review-ui-"))
const mocks = {
  "@/lib/auth/sign-out-client": "export const signOutAndRedirect=async()=>{}",
  "next/link":
    "import React from'react';export default function Link({children,...props}){return React.createElement('a',props,children)}",
  "@/lib/api/client":
    "export const readFreshBrowserSessionUserId=async()=>globalThis.__reviewUI.viewer;export const apiFetchForOwner=(path,owner,init)=>path.endsWith('/review_share')?globalThis.__reviewUI.change(init.method, JSON.parse(init.body??'{}')):globalThis.__reviewUI.send(owner,JSON.parse(init.body),init.signal);export class ApiException extends Error{constructor(status,error){super(error.message);this.status=status;this.error=error}}",
  "@/components/common/ConfirmDialogProvider":
    "export const useConfirmDialog=()=>async()=>true",
  "@/lib/supabase/client":
    "export const createSupabaseBrowserClient=()=>({auth:{onAuthStateChange(cb){const s=globalThis.__reviewUI;s.listeners.add(cb);queueMicrotask(()=>{if(s.listeners.has(cb))cb('INITIAL_SESSION',s.viewer?{user:{id:s.viewer}}:null)});return{data:{subscription:{unsubscribe(){s.listeners.delete(cb)}}}}}}})",
  "@/lib/api/document-review":
    "export const fetchReviewState=async()=>globalThis.__reviewUI.read();export {changeReviewShare} from './src/lib/api/document-review';export const changeReviewComment=async(id,owner,commentId,status)=>globalThis.__reviewUI.comment(commentId,status);export const sendReviewComment=(slug,viewer,input,permit)=>globalThis.__reviewUI.send(viewer,input,permit)",
}
await build({
  absWorkingDir: frontend,
  outfile: join(dir, "fixture.cjs"),
  platform: "node",
  format: "cjs",
  bundle: true,
  logLevel: "silent",
  stdin: {
    resolveDir: frontend,
    loader: "tsx",
    contents:
      "export {ApiException} from '@/lib/api/client';export {enableLock,readLock,updateLock,lockKey} from './src/lib/auth/app-lock/store';export {sendReviewComment as realSend} from './src/lib/api/document-review';export{StrictMode,act,createElement}from'react';export{createRoot}from'react-dom/client';export{PublicReviewPage}from'./src/components/documents/review/PublicReviewPage';export{DocumentReviewControls}from'./src/components/documents/review/DocumentReviewControls';export{ReviewMarkdown}from'./src/components/documents/review/ReviewMarkdown'",
  },
  plugins: [
    {
      name: "fixture",
      setup(b) {
        b.onResolve({ filter: /^(react|react-dom)(\/.*)?$/ }, (a) => ({
          path: req.resolve(a.path),
          external: true,
        }))
        b.onResolve({ filter: /.*/ }, (a) =>
          Object.hasOwn(mocks, a.path)
            ? { path: a.path, namespace: "mock" }
            : undefined,
        )
        b.onLoad({ filter: /.*/, namespace: "mock" }, (a) => ({
          contents: mocks[a.path],
          loader: "js",
          resolveDir: frontend,
        }))
      },
    },
  ],
})
const win = new Window({
  url: "https://app.example/s/ExampleShareToken1234567",
})
for (const key of [
  "window",
  "document",
  "navigator",
  "Element",
  "HTMLElement",
  "HTMLDialogElement",
  "Event",
  "CustomEvent",
  "Node",
])
  Object.defineProperty(globalThis, key, {
    configurable: true,
    value: key === "window" ? win : win[key],
  })
globalThis.IS_REACT_ACT_ENVIRONMENT = true
const {
  ApiException,
  enableLock,
  readLock,
  updateLock,
  lockKey,
  realSend,
  StrictMode,
  act,
  createElement,
  createRoot,
  PublicReviewPage,
  DocumentReviewControls,
  ReviewMarkdown,
} = req(join(dir, "fixture.cjs"))
win.HTMLDialogElement.prototype.showModal = function () {
  this.open = true
}
win.HTMLDialogElement.prototype.close = function () {
  if (this.open) {
    this.open = false
    this.dispatchEvent(new win.Event("close"))
  }
}
after(() => {
  stop()
  win.happyDOM.close()
  rmSync(dir, { recursive: true, force: true })
})
const time = "2026-12-01T09:00:00Z",
  body = "# Plan\n\nA paragraph."
const first = reviewBlocks(body)[1]
const comment = (overrides = {}) => ({
  id: "1",
  section_key: first.section_key,
  section_excerpt: "A paragraph.",
  author_name: "Reader",
  body: "Please review this.",
  status: "open",
  created_at: time,
  is_owner: false,
  ...overrides,
})
const review = (comments = []) => ({
  title: "Example review",
  body,
  updated_at: time,
  allow_comments: true,
  expires_at: null,
  author: { display_name: "Example author" },
  comments,
})
async function fixture(t, Component, props, configure = () => {}) {
  const s = {
    viewer: null,
    listeners: new Set(),
    calls: [],
    state: { share: null, comments: [], unresolved_count: 0 },
    sent: [],
  }
  s.read = async () => s.state
  s.change = async (method, input) => {
    s.calls.push({ method, input })
    s.state = {
      ...s.state,
      share:
        method === "DELETE"
          ? null
          : {
              version: "17",
              share_slug: "ExampleShareToken1234567",
              allow_comments: input?.allow_comments ?? true,
              expires_at: null,
              created_at: time,
              expired: false,
            },
    }
    return s.state
  }
  s.comment = async (id, status) => {
    s.calls.push({ id, status })
    s.state = {
      ...s.state,
      comments: status
        ? s.state.comments.map((c) => (c.id === id ? { ...c, status } : c))
        : s.state.comments.filter((c) => c.id !== id),
      unresolved_count: 0,
    }
    return s.state
  }
  s.send = async (viewer, input) => {
    s.sent.push({ viewer, input })
    return comment({
      ...input,
      id: String(s.sent.length),
      is_owner: Boolean(viewer),
      author_name: viewer ? "Account name" : input.author_name,
    })
  }
  configure(s)
  globalThis.__reviewUI = s
  const container = win.document.createElement("div")
  win.document.body.append(container)
  const root = createRoot(container)
  await act(async () =>
    root.render(
      createElement(StrictMode, null, createElement(Component, props)),
    ),
  )
  const flush = () => act(async () => new Promise((r) => setTimeout(r, 5)))
  await flush()
  const button = (label) =>
    [...container.querySelectorAll("button")].find(
      (b) => b.textContent.trim() === label,
    )
  const press = async (label) => {
    const b = button(label)
    assert.ok(b, label)
    await act(async () => b.click())
    await flush()
  }
  const fill = async (node, value) => {
    assert.ok(node)
    await act(async () => {
      const proto =
        node.tagName === "TEXTAREA"
          ? win.HTMLTextAreaElement.prototype
          : win.HTMLInputElement.prototype
      Object.getOwnPropertyDescriptor(proto, "value").set.call(node, value)
      node.dispatchEvent(new win.Event("input", { bubbles: true }))
      node.dispatchEvent(new win.Event("change", { bubbles: true }))
    })
    await flush()
  }
  t.after(async () => {
    await act(async () => root.unmount())
    container.remove()
  })
  return { s, container, root, press, button, fill, flush }
}

test("review rendering wraps only root blocks, keeps GFM links and HTTPS no-referrer images", async (t) => {
  const markdown =
    "- list\n  - nested\n\n> quote\n\n5. fifth\n\n[reference][r]\n\n![safe](https://example.org/image.png)\n\n![unsafe](http://example.org/image.png)\n\n[r]: https://example.org"
  const f = await fixture(t, ReviewMarkdown, {
    markdown,
    httpsImagesOnly: true,
  })
  assert.equal(
    f.container.querySelectorAll("section[id^=review-]").length,
    reviewBlocks(markdown).length,
  )
  assert.equal(f.container.querySelectorAll("section section").length, 0)
  assert.equal(f.container.querySelector("ol").getAttribute("start"), "5")
  assert.equal(f.container.querySelector("a").href, "https://example.org/")
  assert.equal(f.container.querySelectorAll("img").length, 1)
  assert.equal(
    f.container.querySelector("img").getAttribute("referrerPolicy"),
    "no-referrer",
  )
})
test("review comment names and bodies render as text and moved feedback retains its excerpt", async (t) => {
  const payload = "<script>window.bad=true</script>",
    name = "<img src=x onerror=alert(1)>"
  const f = await fixture(t, PublicReviewPage, {
    slug: "ExampleShareToken1234567",
    review: review([
      comment({ body: payload, author_name: name }),
      comment({
        id: "2",
        section_key: "b:0123456789abcdef:0",
        section_excerpt: "Old paragraph",
      }),
    ]),
  })
  await f.press("コメント 1")
  assert.ok(f.container.textContent.includes(payload))
  assert.ok(f.container.textContent.includes(name))
  assert.equal(f.container.querySelector("script, img[onerror]"), null)
  assert.match(f.container.textContent, /位置が変わったコメント/)
  assert.match(f.container.textContent, /Old paragraph/)
})
test("review guest submission prevents duplicate sends, preserves failures and clears successful drafts", async (t) => {
  const f = await fixture(t, PublicReviewPage, {
    slug: "ExampleShareToken1234567",
    review: review(),
  })
  await f.press("コメント")
  await f.fill(f.container.querySelector("input"), "Guest name")
  await f.fill(f.container.querySelector("textarea"), "Feedback")
  await f.press("コメント")
  await f.press("コメント")
  assert.equal(f.container.querySelector("textarea").value, "Feedback")
  assert.equal(f.container.querySelector("input").value, "Guest name")
  let release,
    calls = 0
  f.s.send = async () => {
    calls++
    return new Promise((resolve) => {
      release = resolve
    })
  }
  await f.press("コメントを送信")
  assert.equal(f.button("送信中…").disabled, true)
  await act(async () =>
    f.container
      .querySelector("form")
      .dispatchEvent(
        new win.Event("submit", { bubbles: true, cancelable: true }),
      ),
  )
  assert.equal(calls, 1)
  await act(async () => release(comment()))
  await f.flush()
  assert.equal(f.container.querySelector("textarea").value, "")
  await f.fill(f.container.querySelector("textarea"), "Keep this draft")
  f.s.send = async () => {
    throw Error("Network failed")
  }
  await f.press("コメントを送信")
  assert.equal(f.container.querySelector("textarea").value, "Keep this draft")
  assert.match(
    f.container.querySelector('[role="alert"]').textContent,
    /Network failed/,
  )
})
test("review signed-in posting uses the current account and discards drafts on account changes", async (t) => {
  const f = await fixture(
    t,
    PublicReviewPage,
    { slug: "ExampleShareToken1234567", review: review() },
    (s) => {
      s.viewer = "viewer-a"
    },
  )
  await f.press("コメント")
  assert.equal(f.container.querySelector("input"), null)
  await f.fill(f.container.querySelector("textarea"), "Signed feedback")
  await f.press("コメントを送信")
  assert.equal(f.s.sent[0].viewer, "viewer-a")
  assert.ok(!Object.hasOwn(f.s.sent[0].input, "author_name"))
  await f.fill(f.container.querySelector("textarea"), "Private draft")
  await act(async () => {
    for (const cb of f.s.listeners)
      cb("SIGNED_IN", { user: { id: "viewer-b" } })
  })
  await f.flush()
  assert.equal(f.container.querySelector("textarea"), null)
  await f.press("コメント")
  assert.equal(f.container.querySelector("textarea").value, "")
})
test("review comment-off surfaces keep feedback readable and hide all input fields", async (t) => {
  const f = await fixture(t, PublicReviewPage, {
    slug: "ExampleShareToken1234567",
    review: { ...review([comment()]), allow_comments: false },
  })
  await f.press("コメント 1")
  assert.match(f.container.textContent, /Please review this/)
  assert.ok(!f.container.querySelector("form"))
  assert.match(f.container.textContent, /コメントは受け付けていません/)
})
test("review owner confirms visibility and expiry before issuing and confirms before revoking", async (t) => {
  const f = await fixture(t, DocumentReviewControls, {
    id: "9",
    owner: "owner-a",
    markdown: body,
    shareOpen: true,
    onShareClose() {},
  })
  assert.equal(f.button("確認してリンクを発行").disabled, true)
  assert.match(f.container.textContent, /リンクを知っている人は誰でも/)
  const select = f.container.querySelector("select")
  await act(async () => {
    select.value = "30d"
    select.dispatchEvent(new win.Event("change", { bubbles: true }))
  })
  const checkboxes = f.container.querySelectorAll('input[type="checkbox"]')
  await act(async () => {
    checkboxes[0].click()
    checkboxes[1].click()
  })
  await f.press("確認してリンクを発行")
  assert.deepEqual(f.s.calls[0], {
    method: "POST",
    input: { expires_in: "30d", allow_comments: false, reissue: false },
  })
  const toggle = f.container.querySelector('input[type="checkbox"]')
  await act(async () => toggle.click())
  assert.deepEqual(f.s.calls.at(-1), {
    method: "PATCH",
    input: { allow_comments: true, expected_version: "17" },
  })
  await f.press("期限を変更")
  assert.deepEqual(f.s.calls.at(-1), {
    method: "PATCH",
    input: { expires_in: "30d", expected_version: "17" },
  })
  await f.press("リンクを失効")
  assert.equal(f.s.calls.length, 3)
  await f.press("失効する")
  assert.deepEqual(f.s.calls[3], {
    method: "DELETE",
    input: { expected_version: "17" },
  })
})
test("review owner resolves, reopens and deletes comments, retaining moved positions", async (t) => {
  const f = await fixture(
    t,
    DocumentReviewControls,
    {
      id: "9",
      owner: "owner-a",
      markdown: body,
      shareOpen: false,
      onShareClose() {},
    },
    (s) => {
      s.state = {
        share: null,
        comments: [
          comment(),
          comment({
            id: "2",
            section_key: "b:0123456789abcdef:0",
            section_excerpt: "Old block",
          }),
        ],
        unresolved_count: 2,
      }
    },
  )
  await f.press("コメント 2")
  assert.match(f.container.textContent, /位置が変わったコメント/)
  assert.match(f.container.textContent, /Old block/)
  await f.press("解決済みにする")
  assert.equal(f.s.calls[0].status, "resolved")
  await f.press("未解決に戻す")
  assert.equal(f.s.calls[1].status, "open")
  await f.press("削除")
  assert.equal(f.s.calls[2].status, undefined)
})

test("review expired links show their status and require confirmed reissue", async (t) => {
  const f = await fixture(
    t,
    DocumentReviewControls,
    {
      id: "9",
      owner: "owner-a",
      markdown: body,
      shareOpen: true,
      onShareClose() {},
    },
    (s) => {
      s.state = {
        share: {
          version: "17",
          share_slug: "ExampleShareToken1234567",
          allow_comments: true,
          expires_at: "2000-01-01T00:00:00Z",
          created_at: time,
          expired: true,
        },
        comments: [],
        unresolved_count: 0,
      }
    },
  )
  assert.match(f.container.textContent, /このリンクは期限切れです/)
  assert.ok(!f.button("期限を変更"))
  assert.ok(!f.button("リンクをコピー"))
  assert.ok(!f.container.querySelector('input[type="checkbox"]'))
  assert.ok(f.button("リンクを失効"))
  await f.press("リンクを再発行")
  assert.equal(f.s.calls.length, 0)
  await f.press("再発行する")
  assert.equal(f.s.calls[0].input.reissue, true)
  assert.equal(f.s.calls[0].input.expected_version, "17")
})

test("review owner post documents preserve existing HTTP images when Obsidian is absent", async (t) => {
  const f = await fixture(t, ReviewMarkdown, {
    markdown: "![existing](http://example.org/image.png)",
  })
  assert.equal(f.container.querySelectorAll("img").length, 1)
  assert.equal(
    f.container.querySelector("img").src,
    "http://example.org/image.png",
  )
})
test("review owner callouts keep their root block identity and existing presentation", async (t) => {
  const markdown = "> [!note] Reminder\n> Keep the existing callout."
  const f = await fixture(t, ReviewMarkdown, { markdown, obsidian: {} })
  const aside = f.container.querySelector('aside[data-callout="note"]')
  assert.ok(aside)
  assert.ok(aside.closest('section[id^="review-"]'))
  assert.match(aside.textContent, /Reminder/)
})

const shareProps = {
  id: "9",
  owner: "owner-a",
  markdown: body,
  shareOpen: true,
  onShareClose() {},
}
function activeShare(expires_at = null) {
  return {
    version: "17",
    share_slug: "ExampleShareToken1234567",
    allow_comments: true,
    expires_at,
    created_at: time,
    expired: false,
  }
}
test("review open dialog retires copy and PATCH controls when the link expires", async (t) => {
  const f = await fixture(t, DocumentReviewControls, shareProps, (s) => {
    s.state.share = activeShare(new Date(Date.now() + 250).toISOString())
  })
  assert.ok(f.button("期限を変更"))
  await act(async () => new Promise((resolve) => setTimeout(resolve, 300)))
  assert.match(f.container.textContent, /このリンクは期限切れです/)
  assert.ok(!f.button("期限を変更"))
  assert.ok(!f.button("リンクをコピー"))
  assert.ok(!f.container.querySelector('input[type="checkbox"]'))
  assert.ok(f.button("リンクを再発行"))
  assert.ok(f.button("リンクを失効"))
  assert.equal(f.s.calls.length, 0)
})
test("review copy denial keeps a selectable URL and manual instructions", async (t) => {
  const f = await fixture(t, DocumentReviewControls, shareProps, (s) => {
    s.state.share = activeShare()
  })
  t.mock.method(win.navigator.clipboard, "writeText", async () => {
    throw Error("denied")
  })
  await f.press("リンクをコピー")
  assert.match(f.container.textContent, /URLを選択してコピー/)
  const url = f.container.querySelector("input[readonly]")
  assert.equal(url.value, "https://app.example/s/ExampleShareToken1234567")
  await act(async () => url.focus())
  assert.equal(url.selectionStart, 0)
  assert.equal(url.selectionEnd, url.value.length)
})
test("review owner jumps to the rendered paragraph and focuses and highlights it", async (t) => {
  const doc = await fixture(t, ReviewMarkdown, { markdown: body })
  const block = doc.container.querySelector(
    "#" + reviewBlockId(first.section_key),
  )
  assert.ok(block)
  const scroll = t.mock.method(block, "scrollIntoView", () => {})
  const f = await fixture(
    t,
    DocumentReviewControls,
    { ...shareProps, shareOpen: false },
    (s) => {
      s.state.comments = [comment()]
      s.state.unresolved_count = 1
    },
  )
  await f.press("コメント 1")
  await f.press("該当箇所へ移動")
  assert.equal(scroll.mock.calls[0].arguments[0].block, "center")
  assert.ok(win.document.activeElement === block)
  assert.ok(block.classList.contains("ring-brand"))
})

test("review locked account reads anonymously, explicitly unlocks to post and relocks on return", async (t) => {
  const owner = "locked-reader"
  await enableLock(owner, "2431")
  updateLock(owner, readLock(owner).salt, { delay: 0 })
  t.after(() => win.localStorage.removeItem(lockKey(owner)))
  const f = await fixture(
    t,
    PublicReviewPage,
    { slug: "ExampleShareToken1234567", review: review([comment()]) },
    (s) => {
      s.viewer = owner
    },
  )
  await f.press("コメント 1")
  assert.match(f.container.textContent, /Please review this/)
  assert.ok(!f.container.querySelector("form"))
  assert.equal(f.container.querySelector("dialog"), null)
  await f.press("ロックを解除してコメントする")
  assert.ok(f.container.querySelector("dialog[open]"))
  await f.press("閲覧に戻る")
  assert.equal(f.container.querySelector("dialog"), null)
  await f.press("ロックを解除してコメントする")
  for (const key of "2431") await f.press(key)
  for (let n = 0; n < 100 && !f.container.querySelector("textarea"); n++)
    await act(async () => new Promise((r) => setTimeout(r, 20)))
  await f.fill(f.container.querySelector("textarea"), "Signed feedback")
  let permit
  f.s.send = async (viewer, input, access) => {
    permit = access
    assert.equal(viewer, owner)
    assert.equal(access.signal.aborted, false)
    return comment({ id: "sent", body: input.body })
  }
  await f.press("コメントを送信")
  assert.ok(permit)
  await act(async () => {
    win.dispatchEvent(new win.Event("pagehide"))
    win.dispatchEvent(new win.Event("pageshow"))
  })
  assert.equal(permit.signal.aborted, true)
  assert.equal(f.container.querySelector("textarea"), null)
  assert.ok(f.button("ロックを解除してコメントする"))
})
test("review unreadable device settings never enable account submission", async (t) => {
  const owner = "damaged"
  win.localStorage.setItem(lockKey(owner), "bad record")
  t.after(() => win.localStorage.removeItem(lockKey(owner)))
  const f = await fixture(
    t,
    PublicReviewPage,
    { slug: "ExampleShareToken1234567", review: review() },
    (s) => {
      s.viewer = owner
    },
  )
  await f.press("コメント")
  assert.ok(!f.container.querySelector("form"))
  assert.ok(f.button("ロックを解除してコメントする"))
})
test("review account API refuses missing, wrong-account and revoked permits before dispatch", async () => {
  const controller = new AbortController()
  const { signal } = controller
  const calls = []
  globalThis.__reviewUI = {
    send: async (...args) => {
      calls.push(args)
      return comment()
    },
  }
  const post = (permit) =>
    realSend(
      "ExampleShareToken1234567",
      "reader",
      { section_key: "doc", body: "Reply" },
      permit,
    )
  await assert.rejects(post(undefined))
  await assert.rejects(post({ owner: "other", signal }))
  controller.abort()
  await assert.rejects(post({ owner: "reader", signal }))
  assert.equal(calls.length, 0)
  const valid = new AbortController()
  await post({ owner: "reader", signal: valid.signal })
  assert.equal(calls.length, 1)
  assert.equal(calls[0][2], valid.signal)
})

for (const [action, method] of [
  ["期限を変更", "PATCH"],
  ["コメントを受け付ける", "PATCH"],
  ["リンクを失効", "DELETE"],
  ["リンクを再発行", "POST"],
]) {
  test(
    "review owner must recheck the replacement after stale " + action,
    async (t) => {
      const f = await fixture(t, DocumentReviewControls, shareProps, (s) => {
        s.state.share = activeShare()
      })
      const next = {
        ...activeShare(),
        share_slug: "ReplacementToken12345678",
        version: "18",
        allow_comments: false,
      }
      f.s.change = async (method, input) => {
        f.s.calls.push({ method, input })
        f.s.state = { ...f.s.state, share: next }
        throw new ApiException(409, { code: "review_stale", message: "stale" })
      }
      const select = f.container.querySelector("select")
      await act(async () => {
        select.value = "never"
        select.dispatchEvent(new win.Event("change", { bubbles: true }))
      })
      if (action === "コメントを受け付ける") {
        await act(async () =>
          f.container.querySelector('input[type="checkbox"]').click(),
        )
      } else {
        await f.press(action)
        if (method === "DELETE") await f.press("失効する")
        if (method === "POST") await f.press("再発行する")
      }
      await f.flush()
      assert.equal(f.s.calls.length, 1)
      assert.equal(f.s.calls[0].method, method)
      assert.equal(f.s.calls[0].input.expected_version, "17")
      assert.equal(
        f.container.querySelector("input[readonly]").value,
        "https://app.example/s/" + next.share_slug,
      )
      assert.equal(f.container.querySelector("select").value, "7d")
      assert.equal(
        f.container.querySelector('input[type="checkbox"]').checked,
        false,
      )
      assert.match(f.container.textContent, /最新の状態を確認/)
      assert.ok(!f.button("失効する") && !f.button("再発行する"))
      assert.ok(!f.s.calls.some((c) => c.input.expected_version === "18"))
      await f.press("リンクを失効")
      assert.equal(f.s.calls.length, 1)
      await f.press("失効する")
      assert.deepEqual(f.s.calls[1], {
        method: "DELETE",
        input: { expected_version: "18" },
      })
    },
  )
}

test("review stale settings stay unavailable on failed reload; retry reads without mutating", async (t) => {
  const f = await fixture(t, DocumentReviewControls, shareProps, (s) => {
    s.state.share = activeShare()
  })
  f.s.read = async () => {
    throw Error("network")
  }
  f.s.change = async (method, input) => {
    f.s.calls.push({ method, input })
    throw new ApiException(409, { code: "review_stale", message: "stale" })
  }
  await f.press("リンクを再発行")
  await f.press("再発行する")
  assert.ok(!f.container.querySelector("input[readonly]"))
  assert.ok(!f.button("再発行する"))
  f.s.read = async () => ({ ...f.s.state, share: null })
  await f.press("再読み込み")
  assert.ok(f.button("確認してリンクを発行").disabled)
  assert.equal(f.s.calls.length, 1)
})
