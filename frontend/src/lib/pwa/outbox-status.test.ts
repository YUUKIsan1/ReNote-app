import assert from "node:assert/strict"
import { describe, it } from "node:test"
import {
  OFFLINE_BANNER_TEXT,
  outboxCountLabel,
  outboxItemLabel,
  outboxItemText,
  outboxPreview,
  shouldResetOutboxView,
  summarizeOutbox,
} from "./outbox-status.ts"

const memo = (id: number, text: string, extra: Record<string, unknown> = {}) => ({
  id,
  path: "/api/v1/memos",
  body: JSON.stringify({ memo: { memo_text: text } }),
  ...extra,
})
const task = (id: number, title: string) => ({ id, path: "/api/v1/tasks", body: JSON.stringify({ task: { title } }) })

describe("outbox status", () => {
  it("counts two memos and one task as 送信待ち 3件", () => {
    const summary = summarizeOutbox([memo(1, "a"), memo(2, "b"), task(3, "c")], null)
    assert.equal(summary.waiting, 3)
    assert.equal(outboxCountLabel(summary), "送信待ち 3件")
  })

  it("marks the item being sent and failed items", () => {
    const summary = summarizeOutbox([memo(1, "a"), memo(2, "b", { failedAt: 1 }), task(3, "c")], 1)
    assert.deepEqual(
      summary.rows.map((row) => [row.id, row.status, row.statusLabel, row.label]),
      [
        [1, "sending", "送信中", "メモ"],
        [2, "failed", "失敗", "メモ"],
        [3, "pending", "送信待ち", "作業"],
      ],
    )
    assert.equal(summary.waiting, 2)
    assert.equal(summary.failed, 1)
    assert.equal(outboxCountLabel(summary), "送信待ち 2件・失敗 1件")
  })

  it("shows nothing when the outbox is empty", () => {
    assert.equal(outboxCountLabel(summarizeOutbox([], null)), null)
  })

  it("only previews the first characters of the body", () => {
    const long = "あ".repeat(50)
    const row = summarizeOutbox([memo(1, `${long}\n秘密の続き`)], null).rows[0]
    assert.equal(row.preview, `${"あ".repeat(20)}…`)
    assert.doesNotMatch(row.preview, /秘密/)
    assert.equal(outboxPreview("  改行\n\nあり  "), "改行 あり")
  })

  it("extracts text for copy and falls back to the raw body", () => {
    assert.equal(outboxItemText(memo(1, "本文")), "本文")
    assert.equal(outboxItemText(task(1, "件名")), "件名")
    assert.equal(outboxItemText({ body: "not json" }), "not json")
    assert.equal(outboxItemLabel({ path: "/api/v1/other" }), "作成")
  })

  it("uses the same wording as /~offline", async () => {
    const { readFileSync } = await import("node:fs")
    const page = readFileSync(new URL("../../app/~offline/page.tsx", import.meta.url), "utf8")
    assert.match(page, /OFFLINE_BANNER_TEXT/)
    assert.match(OFFLINE_BANNER_TEXT, /送信待ち/)
  })
})

describe("offline UI wiring", () => {
  const read = async (path: string) => {
    const { readFileSync } = await import("node:fs")
    return readFileSync(new URL(`../../${path}`, import.meta.url), "utf8")
  }

  it("renders the banner below the header instead of fixed over it", async () => {
    const shell = await read("components/layout/AppShell.tsx")
    const header = shell.indexOf("<MobileHeader ")
    assert.ok(header >= 0 && header < shell.indexOf('<OutboxStatusBar placement="inline" />'))
    const bar = await read("components/common/OutboxStatusBar.tsx")
    assert.match(bar, /pt-\[env\(safe-area-inset-top\)\]/)
  })

  it("blocks unsupported document writes while offline and keeps edit conflict protection", async () => {
    const editor = await read("components/documents/EditDocumentClient.tsx")
    assert.match(editor, /canQueue = !!baseUpdatedAt && !protection\?\.protection_enabled && !isSheet/)
    assert.match(editor, /offlineBlocked = isOffline && !canQueue/)
    const guards = [
      {
        path: "components/documents/EditDocumentClient.tsx",
        disabled: /disabled=\{submitting \|\| offlineBlocked \|\| conflict\}/,
        saveDisabled: /saveDisabled=\{offlineBlocked \|\| conflict\}/,
      },
      {
        path: "components/documents/NewDocumentClient.tsx",
        disabled: /disabled=\{submitting \|\| isOffline\}/,
        saveDisabled: /saveDisabled=\{isOffline\}/,
      },
    ]
    for (const { path, disabled, saveDisabled } of guards) {
      const source = await read(path)
      assert.match(source, disabled, path)
      assert.match(source, saveDisabled, path)
    }
    const detail = await read("components/documents/DocumentDetailClient.tsx")
    for (const flag of ["publishing", "preparingForPublish", "closing", "deleting"]) {
      assert.match(detail, new RegExp(`disabled=\\{${flag} \\|\\| isOffline\\}`), flag)
    }
  })
})

describe("outbox view account safety", () => {
  it("clears the view on sign-out or account switch, not on token refresh", () => {
    assert.equal(shouldResetOutboxView("user-a", "user-b"), true)
    assert.equal(shouldResetOutboxView("user-a", null), true)
    assert.equal(shouldResetOutboxView("user-a", "user-a"), false)
    assert.equal(shouldResetOutboxView(null, "user-b"), false)
  })

  it("reads the owner without waiting on an offline token refresh and closes an empty sheet", async () => {
    const { readFileSync } = await import("node:fs")
    const bar = readFileSync(new URL("../../components/common/OutboxStatusBar.tsx", import.meta.url), "utf8")
    assert.match(bar, /readFreshBrowserSessionUserId/)
    assert.doesNotMatch(bar, /auth\.getSession\(\)/)
    assert.match(bar, /if \(shouldResetOutboxView\(ownerRef\.current, session\?\.user\?\.id \?\? null\)\) clearView\(\)/)
    assert.match(bar, /if \(next\.length === 0\) setOpen\(false\)/)
  })
})
