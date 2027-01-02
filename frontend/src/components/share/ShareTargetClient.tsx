"use client"

import Link from "next/link"
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react"
import { ActionLabel } from "@/components/common/ActionFeedback"
import { ApiException, readFreshBrowserSessionUserId } from "@/lib/api/client"
import { createMemo } from "@/lib/api/memos"
import { createTask } from "@/lib/api/tasks"
import { createLoginPath } from "@/lib/auth/redirects"
import { QueuedOfflineError } from "@/lib/pwa/outbox"
import {
  beginSave, cancelShare, dispatchSave, editShare, expireEditor, finishSave,
  getEditor, openEditor, reconcileEditor, stopSave, subscribeEditor, type SaveKind,
} from "@/lib/share/editor"
import { SHARE_OWNER } from "@/lib/share/handoff"
import { watchShareSession } from "@/lib/share/session"
import { cleanShareBody, cleanShareText, readShareTarget, SHARE_LIMITS } from "@/lib/share/share-target"

const field = "mt-2 min-h-11 w-full min-w-0 rounded-lg border border-border-default bg-primary px-3 py-3 text-base text-text-primary outline-none placeholder:text-text-muted focus-visible:border-brand focus-visible:ring-2 focus-visible:ring-brand/30"

export function ShareTargetClient() {
  const editor = useSyncExternalStore(subscribeEditor, getEditor, () => null)
  const [owner, setOwner] = useState<string | null>()
  const [accountChanged, setAccountChanged] = useState(false)
  const loginHref = createLoginPath("/share")
  const liveOwner = useRef<string | null>(null)
  const entry = editor?.owner === owner ? editor : null
  const { draft, memoText = "", taskTitle = "", error, result } = entry ?? {}
  const saving = entry?.saving?.attempt.kind

  const invalidate = useCallback(() => {
    reconcileEditor(null)
    liveOwner.current = null
    setAccountChanged(true)
    setOwner(null)
  }, [])

  useEffect(() => {
    if (window.location.search || window.location.hash) {
      window.history.replaceState(window.history.state, "", "/share")
    }
    let pinnedOwner: string | null = null
    const stop = watchShareSession((id, signedOut) => {
      if (signedOut || (id && pinnedOwner && id !== pinnedOwner)) {
        invalidate()
        return
      }
      liveOwner.current = id ?? null
      if (id) {
        pinnedOwner = id
        openEditor(id)
      }
      setOwner(id)
    }, "editor")
    const storage = (event: StorageEvent) => {
      if (pinnedOwner && (event.key === null || (event.key === SHARE_OWNER && event.newValue !== pinnedOwner))) invalidate()
    }
    const hide = (event: PageTransitionEvent) => { if (event.persisted) invalidate() }
    window.addEventListener("storage", storage)
    window.addEventListener("pagehide", hide)
    window.addEventListener("focus", expireEditor)
    return () => {
      stop()
      window.removeEventListener("storage", storage)
      window.removeEventListener("pagehide", hide)
      window.removeEventListener("focus", expireEditor)
    }
  }, [invalidate])

  async function save(kind: SaveKind) {
    if (!owner || accountChanged || !entry || liveOwner.current !== owner) return
    const body = cleanShareBody(memoText).slice(0, SHARE_LIMITS.memo)
    const title = cleanShareText(taskTitle).slice(0, SHARE_LIMITS.title)
    if ((kind === "memo" && !body) || (kind === "task" && !title)) return
    const attempt = beginSave(entry, kind)
    if (!attempt) return
    try {
      const current = await readFreshBrowserSessionUserId()
      if (getEditor()?.saving?.attempt !== attempt) return
      if (liveOwner.current !== owner || !current) {
        stopSave(attempt)
        if (!current) {
          setOwner(null)
          liveOwner.current = null
        }
        return
      }
      if (current !== owner) {
        invalidate()
        return
      }
      if (!dispatchSave(attempt)) return
      if (kind === "memo") await createMemo({ memo_text: body, mode: "quick" }, owner)
      else {
        // Keep the shared source URL even when the user edits the note body.
        const sourceUrl = draft?.url || draft?.externalUrl || ""
        const source = [body, sourceUrl && !body.includes(sourceUrl) ? sourceUrl : ""].filter(Boolean).join("\n")
        const externalUrl = draft?.url ? draft.externalUrl : draft?.externalUrl ?? readShareTarget(new URLSearchParams({ text: body })).externalUrl
        await createTask({ title, source_memo_text: source, delegation_type: "other", time_budget_minutes: 30, ...(externalUrl ? { external_url: externalUrl } : {}) }, owner)
      }
      finishSave(attempt, false)
    } catch (cause) {
      if (getEditor()?.saving?.attempt !== attempt) return
      if (cause instanceof QueuedOfflineError) finishSave(attempt, true)
      else if (cause instanceof ApiException && cause.error.code === "session_mismatch") invalidate()
      else stopSave(attempt, true)
    }
  }

  return (
    <section aria-labelledby="share-title" className="mx-auto w-full min-w-0 max-w-2xl space-y-6 px-4 py-6 pb-[calc(7rem+env(safe-area-inset-bottom))] md:px-8">
      <header>
        <p className="text-xs font-semibold text-text-muted">共有した内容を残す</p>
        <h1 id="share-title" className="mt-2 text-2xl font-semibold text-text-primary">ReNote に保存</h1>
        <p className="mt-2 text-sm leading-6 text-text-secondary">内容を確認して、メモかタスクとして保存できます。</p>
      </header>
      {owner === undefined ? <p role="status" className="text-sm text-text-secondary">ログイン状態を確認しています…</p>
        : !owner || !entry || !draft || accountChanged ? <div className="space-y-4 rounded-lg border border-border-default bg-card p-4">
          <p role="alert" className="text-sm leading-6 text-text-secondary">{accountChanged ? "アカウントが変わりました。この画面を開き直してから保存してください。" : "ログインして、共有した内容を保存してください。"}</p>
          <Link className="action-primary min-h-11" href={loginHref}>ログインする</Link>
        </div> : result ? <div className="space-y-4 rounded-lg border border-border-default bg-card p-4">
          <p role="status" className="text-sm leading-6 text-text-primary">{result.queued ? "オフラインのため保存に回しました。オンライン復帰時に送信します。" : result.kind === "memo" ? "メモに保存しました。" : "タスクとして保存しました。"}</p>
          <Link className="action-primary min-h-11" href={result.kind === "memo" ? "/memos" : "/tasks"}>{result.kind === "memo" ? "メモ一覧へ" : "タスク一覧へ"}</Link>
          <p className="text-xs leading-5 text-text-muted">この画面は閉じてかまいません。続けて保存する場合は、新しい内容を共有してください。</p>
        </div> : <div className="space-y-5 rounded-lg border border-border-default bg-card p-4 sm:p-6">
          {!saving && !error && !draft.memoText && <p className="text-sm leading-6 text-text-secondary">共有した内容がありません。ログイン後にもう一度共有するか、本文やリンクを貼り付けてください。</p>}
          {draft.truncated && <p role="status" className="text-sm leading-6 text-status-pending">長い共有内容は入力欄の上限まで取り込みました。保存前に内容を確認してください。</p>}
          <label className="block text-sm font-medium text-text-primary" htmlFor="share-body">メモの本文<textarea id="share-body" className={`${field} min-h-48 resize-y leading-7`} maxLength={SHARE_LIMITS.memo} disabled={Boolean(saving)} placeholder="気づきやリンクを貼り付ける" value={memoText} onChange={event => editShare(entry, { memoText: event.target.value })} /></label>
          <label className="block text-sm font-medium text-text-primary" htmlFor="share-task-title">タスク名<input id="share-task-title" className={field} maxLength={SHARE_LIMITS.title} disabled={Boolean(saving)} placeholder="次にする作業を入力" value={taskTitle} onChange={event => editShare(entry, { taskTitle: event.target.value })} /></label>
          <p className="text-xs leading-5 text-text-muted">タスクには本文と共有元の URL も残します。リンク先の情報は取得しません。</p>
          {error && <p role="alert" className="text-sm leading-6 text-status-failed">{error}</p>}
          <div className="grid gap-3 sm:grid-cols-2">
            <button type="button" className="action-primary min-h-11 w-full" disabled={Boolean(saving) || !memoText.trim()} aria-busy={saving === "memo"} onClick={() => void save("memo")}><ActionLabel busy={saving === "memo"} pendingText="保存中…">メモに保存</ActionLabel></button>
            <button type="button" className="action-primary min-h-11 w-full" disabled={Boolean(saving) || !taskTitle.trim()} aria-busy={saving === "task"} onClick={() => void save("task")}><ActionLabel busy={saving === "task"} pendingText="保存中…">タスクとして保存</ActionLabel></button>
          </div>
          <button type="button" className="action-danger min-h-11 w-full" disabled={Boolean(saving) || (!memoText && !taskTitle && !draft.memoText)} onClick={() => cancelShare(entry)}>共有を取り消す</button>
        </div>}
      <p className="text-xs leading-6 text-text-muted">Android では、インストールした ReNote を共有メニューから選べます。iOS の共有メニューには表示されないため、この画面に貼り付けてください。</p>
    </section>
  )
}
