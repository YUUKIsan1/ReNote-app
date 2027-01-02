"use client"

import { useEffect, useId, useMemo, useRef, useState } from "react"
import { MessageSquare, Copy, Check, X } from "lucide-react"
import { useConfirmDialog } from "@/components/common/ConfirmDialogProvider"
import { ApiException } from "@/lib/api/client"
import {
  changeReviewComment,
  changeReviewShare,
  fetchReviewState,
  type ReviewComment,
  type ReviewSettings,
  type ReviewState,
} from "@/lib/api/document-review"
import {
  groupReviewComments,
  reviewBlocks,
  reviewBlockId,
} from "@/lib/documents/review-blocks"
import { ReviewCommentCard } from "./ReviewCommentCard"

type Props = {
  id: string
  owner: string
  markdown: string
  shareOpen: boolean
  onShareClose: () => void
}
export function DocumentReviewControls({
  id,
  owner,
  markdown,
  shareOpen,
  onShareClose,
}: Props) {
  const [state, setState] = useState<ReviewState>(),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [panel, setPanel] = useState(false),
    [reload, setReload] = useState(0)
  const [recheck, setRecheck] = useState(false)
  const [unsupported, setUnsupported] = useState(false)
  const alive = useRef(true),
    inflight = useRef(false),
    confirm = useConfirmDialog()
  const groups = useMemo(
    () => groupReviewComments(reviewBlocks(markdown), state?.comments ?? []),
    [markdown, state?.comments],
  )
  useEffect(() => {
    alive.current = true
    const controller = new AbortController()
    fetchReviewState(id, owner, controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) {
          setState(result)
          setError("")
          setUnsupported(false)
        }
      })
      .catch((reason) => {
        if (!controller.signal.aborted) {
          setUnsupported(
            reason instanceof ApiException && reason.status === 404,
          )
          setError("確認コメントを取得できませんでした")
        }
      })
    return () => {
      alive.current = false
      controller.abort()
    }
  }, [id, owner, reload])
  async function update(fn: () => Promise<ReviewState>) {
    if (inflight.current) return false
    inflight.current = true
    setBusy(true)
    setRecheck(false)
    setError("")
    try {
      const result = await fn()
      if (alive.current) setState(result)
      return true
    } catch (reason) {
      if (!alive.current) return false
      if (
        reason instanceof ApiException &&
        reason.status === 409 &&
        (reason.error.code === "review_stale" ||
          reason.error.code === "review_exists")
      ) {
        // Drop the stale URL and confirmation. Never replay this action on the new link.
        setState(undefined)
        setRecheck(true)
        setReload((n) => n + 1)
      } else {
        setError(
          reason instanceof ApiException
            ? reason.message
            : "保存できませんでした。再度お試しください",
        )
      }
      return false
    } finally {
      inflight.current = false
      if (alive.current) setBusy(false)
    }
  }
  async function remove(comment: ReviewComment) {
    if (
      await confirm({
        title: "コメントを削除しますか？",
        description: "この操作は取り消せません。",
        confirmLabel: "削除する",
      })
    )
      await update(() => changeReviewComment(id, owner, comment.id))
  }
  function go(key: string) {
    const node = window.document.getElementById(reviewBlockId(key))
    if (!node) return
    node.scrollIntoView({
      block: "center",
      behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches
        ? "instant"
        : "smooth",
    })
    node.focus({ preventScroll: true })
    node.classList.add("ring-2", "ring-brand")
    window.setTimeout(() => node.classList.remove("ring-2", "ring-brand"), 1800)
  }
  function comments(
    items: ReviewComment[],
    sectionKey?: string,
    moved = false,
  ) {
    const render = (comment: ReviewComment) => (
      <ReviewCommentCard key={comment.id} comment={comment}>
        {moved && (
          <p className="mt-3 border-l-2 border-border-default pl-3 text-sm text-text-muted">
            {comment.section_excerpt || "元の箇所"}
          </p>
        )}
        <div className="mt-3 flex flex-wrap gap-2">
          {sectionKey && (
            <button
              type="button"
              className="action-secondary min-h-11"
              onClick={() => go(sectionKey)}
            >
              該当箇所へ移動
            </button>
          )}
          <button
            type="button"
            className="action-secondary min-h-11"
            disabled={busy}
            onClick={() =>
              void update(() =>
                changeReviewComment(
                  id,
                  owner,
                  comment.id,
                  comment.status === "open" ? "resolved" : "open",
                ),
              )
            }
          >
            {comment.status === "open" ? "解決済みにする" : "未解決に戻す"}
          </button>
          <button
            type="button"
            className="action-danger min-h-11"
            disabled={busy}
            onClick={() => void remove(comment)}
          >
            削除
          </button>
        </div>
      </ReviewCommentCard>
    )
    const open = items.filter((c) => c.status === "open"),
      resolved = items.filter((c) => c.status === "resolved")
    return (
      <div className="space-y-3">
        {open.map(render)}
        {resolved.length > 0 && (
          <details>
            <summary className="flex min-h-11 cursor-pointer items-center text-sm text-text-muted">
              解決済み {resolved.length}件
            </summary>
            <div className="space-y-3">{resolved.map(render)}</div>
          </details>
        )}
      </div>
    )
  }
  return (
    <section className="my-5 min-w-0" aria-label="確認コメント">
      {!unsupported && (
        <button
          type="button"
          className="action-secondary min-h-11"
          aria-expanded={panel}
          onClick={() => setPanel(!panel)}
        >
          <MessageSquare className="size-4" aria-hidden />
          コメント {state?.unresolved_count ?? 0}
        </button>
      )}
      {panel && (
        <div className="mt-4 space-y-5 rounded-lg border border-border-default bg-secondary p-3 sm:p-4">
          <h2 className="text-lg font-semibold text-text-primary">
            確認コメント
          </h2>
          {!state && !error && (
            <p className="text-sm text-text-muted" role="status">
              読み込み中…
            </p>
          )}
          {state?.comments.length === 0 && (
            <p className="text-sm text-text-muted">まだコメントはありません</p>
          )}
          {groups.document.length > 0 && (
            <div>
              <h3 className="mb-3 text-sm font-semibold text-text-secondary">
                ドキュメント全体
              </h3>
              {comments(groups.document)}
            </div>
          )}
          {[...groups.blocks].map(([key, items]) => (
            <div key={key}>
              <h3 className="mb-3 text-sm font-semibold text-text-secondary">
                {items[0].section_excerpt || "本文の箇所"}
              </h3>
              {comments(items, key)}
            </div>
          ))}
          {groups.moved.length > 0 && (
            <div>
              <h3 className="mb-3 text-sm font-semibold text-text-secondary">
                位置が変わったコメント
              </h3>
              {comments(groups.moved, undefined, true)}
            </div>
          )}
        </div>
      )}
      {error && !shareOpen && !unsupported && (
        <p role="alert" className="mt-3 text-sm text-status-failed">
          {error}{" "}
          <button
            type="button"
            className="min-h-11 underline"
            onClick={() => setReload((n) => n + 1)}
          >
            再読み込み
          </button>
        </p>
      )}
      {shareOpen && (
        <ReviewShareDialog
          key={reload}
          state={state}
          busy={busy}
          error={
            unsupported
              ? "確認用リンクは準備中です"
              : error ||
                (state && recheck
                  ? "リンクが変更されました。最新の状態を確認してから、もう一度操作してください。"
                  : "")
          }
          onClose={onShareClose}
          onRetry={() => setReload((n) => n + 1)}
          onChange={(method, input) =>
            update(() =>
              changeReviewShare(
                id,
                owner,
                method,
                state?.share
                  ? { ...input, expected_version: state.share.version }
                  : input,
              ),
            )
          }
        />
      )}
    </section>
  )
}
function ReviewShareDialog({
  state,
  busy,
  error,
  onClose,
  onRetry,
  onChange,
}: {
  state?: ReviewState
  busy: boolean
  error: string
  onClose: () => void
  onRetry: () => void
  onChange: (
    method: "POST" | "PATCH" | "DELETE",
    input?: ReviewSettings,
  ) => Promise<boolean>
}) {
  const titleId = useId()
  const dialog = useRef<HTMLDialogElement>(null)
  const [expiry, setExpiry] = useState<"7d" | "30d" | "never">("7d"),
    [allow, setAllow] = useState(true),
    [ack, setAck] = useState(false),
    [copied, setCopied] = useState(false),
    [copyError, setCopyError] = useState("")
  const [confirmation, setConfirmation] = useState<"reissue" | "revoke" | null>(
    null,
  )
  const [origin, setOrigin] = useState("")
  const share = state?.share
  const expiresAt = share?.expires_at
  const [elapsed, setElapsed] = useState<string>()
  const expired = share?.expired || (!!expiresAt && elapsed === expiresAt)
  useEffect(() => {
    if (!expiresAt || share?.expired) return
    const expiryValue = expiresAt
    const deadline = Date.parse(expiryValue)
    let timer: number
    function check() {
      window.clearTimeout(timer)
      const remaining = deadline - Date.now()
      if (remaining > 0) {
        // A 30-day link exceeds the browser's signed 32-bit timer range.
        timer = window.setTimeout(check, Math.min(remaining, 2_147_483_647))
      } else {
        setElapsed(expiryValue)
      }
    }
    check()
    document.addEventListener("visibilitychange", check)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener("visibilitychange", check)
    }
  }, [expiresAt, share?.expired])
  useEffect(() => {
    const node = dialog.current
    if (node && !node.open) node.showModal()
    queueMicrotask(() => setOrigin(window.location.origin))
    // Removing the element closes its top-layer entry. An effect cleanup
    // close would emit onClose during StrictMode replay and dismiss the sheet.
  }, [])
  const url = share && origin ? `${origin}/s/${share.share_slug}` : ""
  async function copy() {
    try {
      await navigator.clipboard.writeText(url)
      setCopied(true)
      setCopyError("")
    } catch {
      setCopyError("コピーできませんでした。URLを選択してコピーしてください")
    }
  }
  async function act() {
    const saved =
      confirmation === "revoke"
        ? await onChange("DELETE")
        : await onChange("POST", {
            expires_in: expiry,
            allow_comments: share ? share.allow_comments : allow,
            reissue: confirmation === "reissue",
          })
    if (saved) {
      setConfirmation(null)
      setAck(false)
      setCopied(false)
      setCopyError("")
    }
  }
  return (
    <dialog
      ref={dialog}
      aria-labelledby={titleId}
      onClose={onClose}
      onCancel={(event) => {
        if (busy) event.preventDefault()
      }}
      className="fixed inset-0 m-auto max-h-[90dvh] w-[calc(100%_-_2rem)] max-w-lg overflow-y-auto rounded-xl border border-border-default bg-card p-5 text-text-primary shadow-xl backdrop:bg-primary/80 [overflow-wrap:anywhere] sm:p-6"
    >
      <div className="flex items-center justify-between gap-2">
        <h2 id={titleId} className="text-xl font-semibold">
          確認用リンクを共有
        </h2>
        <button
          type="button"
          className="flex size-11 shrink-0 items-center justify-center rounded-md hover:bg-hover"
          aria-label="閉じる"
          disabled={busy}
          onClick={() => dialog.current?.close()}
        >
          <X className="size-5" />
        </button>
      </div>
      {!state ? (
        <div className="mt-5">
          <p className="text-sm text-text-muted">{error || "読み込み中…"}</p>
          {error && (
            <button
              type="button"
              className="action-secondary mt-3 min-h-11"
              onClick={onRetry}
            >
              再読み込み
            </button>
          )}
        </div>
      ) : (
        <>
          {share ? (
            <div className="mt-5 space-y-4">
              <p
                className={`text-sm ${expired ? "text-status-pending" : "text-text-secondary"}`}
              >
                {expired
                  ? "このリンクは期限切れです"
                  : "リンクを知っている人が現在の内容を閲覧できます"}
              </p>
              {!expired && (
                <>
                  <label className="block text-sm text-text-secondary">
                    確認用URL
                    <input
                      readOnly
                      value={url}
                      onFocus={(event) => event.target.select()}
                      className="mt-2 min-h-11 w-full rounded-md border border-border-default bg-primary px-3 text-base text-text-primary"
                    />
                  </label>
                  <button
                    type="button"
                    className="action-secondary min-h-11"
                    onClick={() => void copy()}
                    disabled={!url}
                  >
                    <span aria-hidden>
                      {copied ? (
                        <Check className="size-4" />
                      ) : (
                        <Copy className="size-4" />
                      )}
                    </span>
                    {copied ? "コピー済み" : "リンクをコピー"}
                  </button>
                  {copyError && (
                    <p role="alert" className="text-sm text-status-failed">
                      {copyError}
                    </p>
                  )}
                </>
              )}
              <p className="text-sm text-text-muted">
                期限:{" "}
                {share.expires_at
                  ? new Date(share.expires_at).toLocaleString("ja-JP", {
                      timeZone: "Asia/Tokyo",
                    })
                  : "無期限"}
              </p>
              {!expired && (
                <label className="flex min-h-11 items-center gap-3 text-sm">
                  <input
                    type="checkbox"
                    className="size-5 accent-brand"
                    checked={share.allow_comments}
                    disabled={busy}
                    onChange={(event) =>
                      void onChange("PATCH", {
                        allow_comments: event.target.checked,
                      })
                    }
                  />
                  コメントを受け付ける
                </label>
              )}
            </div>
          ) : (
            <p className="mt-5 text-sm leading-7 text-text-secondary">
              リンクを知っている人は誰でも、このドキュメントの現在の内容を閲覧できます。コメントを受け付ける場合はコメントもできます。
            </p>
          )}
          {(!expired || confirmation === "reissue") && (
            <label className="mt-5 block text-sm text-text-secondary">
              {expired
                ? "再発行するリンクの期限"
                : share
                  ? "期限を変更・再発行"
                  : "期限"}
              <select
                className="mt-2 min-h-11 w-full rounded-md border border-border-default bg-primary px-3 text-base text-text-primary"
                value={expiry}
                disabled={busy}
                onChange={(event) =>
                  setExpiry(event.target.value as typeof expiry)
                }
              >
                <option value="7d">7日</option>
                <option value="30d">30日</option>
                <option value="never">無期限</option>
              </select>
            </label>
          )}
          {!share && (
            <label className="mt-3 flex min-h-11 items-center gap-3 text-sm">
              <input
                type="checkbox"
                className="size-5 accent-brand"
                checked={allow}
                disabled={busy}
                onChange={(event) => setAllow(event.target.checked)}
              />
              コメントを受け付ける
            </label>
          )}
          <p className="mt-4 text-sm leading-6 text-text-muted">
            暗号化保護をオンにするとリンクは失効し、確認コメントは削除されます。
          </p>
          {!share && (
            <label className="mt-3 flex min-h-11 items-center gap-3 text-sm">
              <input
                type="checkbox"
                className="size-5 shrink-0 accent-brand"
                checked={ack}
                disabled={busy}
                onChange={(event) => setAck(event.target.checked)}
              />
              共有範囲を確認しました
            </label>
          )}
          {confirmation ? (
            <div className="mt-5 rounded-md border border-border-default bg-secondary p-4">
              <p className="text-sm leading-7">
                {confirmation === "reissue"
                  ? "再発行すると旧リンクは使えなくなります。以前のコメントは作成者だけが確認できます。"
                  : "リンクを失効すると、確認者は閲覧・投稿できなくなります。コメントは作成者の画面に残ります。"}
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={busy}
                  className="action-danger min-h-11"
                  onClick={() => void act()}
                >
                  {confirmation === "reissue" ? "再発行する" : "失効する"}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  className="action-secondary min-h-11"
                  onClick={() => setConfirmation(null)}
                >
                  キャンセル
                </button>
              </div>
            </div>
          ) : (
            <div className="mt-5 flex flex-wrap gap-2">
              {share ? (
                <>
                  {!expired && (
                    <button
                      type="button"
                      className="action-secondary min-h-11"
                      disabled={busy}
                      onClick={() =>
                        void onChange("PATCH", { expires_in: expiry })
                      }
                    >
                      期限を変更
                    </button>
                  )}
                  <button
                    type="button"
                    className="action-secondary min-h-11"
                    disabled={busy}
                    onClick={() => setConfirmation("reissue")}
                  >
                    リンクを再発行
                  </button>
                  <button
                    type="button"
                    className="action-danger min-h-11"
                    disabled={busy}
                    onClick={() => setConfirmation("revoke")}
                  >
                    リンクを失効
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  className="action-primary min-h-11"
                  disabled={busy || !ack}
                  onClick={() => void act()}
                >
                  確認してリンクを発行
                </button>
              )}
            </div>
          )}
          {busy && (
            <p role="status" className="mt-3 text-sm text-text-muted">
              保存中…
            </p>
          )}
          {error && (
            <p role="alert" className="mt-3 text-sm text-status-failed">
              {error}
            </p>
          )}
        </>
      )}
    </dialog>
  )
}
