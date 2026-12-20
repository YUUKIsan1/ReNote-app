"use client"

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { ArrowLeft, Loader2, Search, X } from "lucide-react"
import { createMemo, deleteMemo, fetchMemos, type MemoRecord } from "@/lib/api/memos"
import { listOutbox, QueuedOfflineError } from "@/lib/pwa/outbox"
import { OUTBOX_FLUSHED_EVENT } from "@/lib/pwa/outbox-sync"
import { createSupabaseBrowserClient } from "@/lib/supabase/client"
import { readFreshBrowserSessionUserId } from "@/lib/api/client"
import { filterQuickMemos, formatMemoTimestamp, groupQuickMemos } from "@/lib/memos/quick-memos"
import {
  matchesQuickMemoShortcut,
  QUICK_MEMO_SHORTCUT_CHANGED_EVENT,
  readQuickMemoShortcut,
  type QuickMemoShortcut,
} from "@/lib/quick-memo-shortcut"

const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  '[tabindex]:not([tabindex="-1"])',
].join(",")

type QuickMemoOptions = { projectId?: string; projectName?: string; ownerId?: string }
type ProjectMemoScope = { projectId: string; projectName: string; ownerId: string }
const QuickMemoContext = createContext<{
  openQuickMemo: (options?: QuickMemoOptions) => void
  projectScope: ProjectMemoScope | null
  registerProject: (scope: ProjectMemoScope) => () => void
} | null>(null)

export function ProjectQuickMemoScope(scope: ProjectMemoScope) {
  const register = useContext(QuickMemoContext)?.registerProject
  const { projectId, projectName, ownerId } = scope
  useEffect(() => register?.({ projectId, projectName, ownerId }), [register, projectId, projectName, ownerId])
  return null
}

export function useQuickMemo() {
  const context = useContext(QuickMemoContext)
  if (!context) throw new Error("useQuickMemo must be used within QuickMemoProvider")
  return context
}

export function QuickMemoProvider({ children }: { children: ReactNode }) {
  const [projects, setProjects] = useState<Array<{ token: symbol; scope: ProjectMemoScope }>>([])
  const registerProject = useCallback((scope: ProjectMemoScope) => {
    const token = Symbol()
    setProjects(current => [...current, { token, scope }])
    return () => setProjects(current => current.filter(item => item.token !== token))
  }, [])
  const [dialog, setDialog] = useState<QuickMemoOptions | null>(null)
  const [shortcut, setShortcut] = useState<QuickMemoShortcut>("mod-shift-m")
  const openQuickMemo = useCallback((options?: QuickMemoOptions) => {
    const destination = typeof options?.projectId === "string"
      ? { projectId: options.projectId, projectName: options.projectName, ownerId: options.ownerId }
      : {}
    setDialog((current) => current ?? destination)
  }, [])

  useEffect(() => {
    const syncShortcut = () => setShortcut(readQuickMemoShortcut())
    syncShortcut()
    window.addEventListener(QUICK_MEMO_SHORTCUT_CHANGED_EVENT, syncShortcut)
    window.addEventListener("storage", syncShortcut)
    return () => {
      window.removeEventListener(QUICK_MEMO_SHORTCUT_CHANGED_EVENT, syncShortcut)
      window.removeEventListener("storage", syncShortcut)
    }
  }, [])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || !matchesQuickMemoShortcut(event, shortcut)) return
      event.preventDefault()
      openQuickMemo()
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [shortcut, openQuickMemo])

  return (
    <QuickMemoContext.Provider value={{ openQuickMemo, projectScope: projects.at(-1)?.scope ?? null, registerProject }}>
      {children}
      {dialog && <QuickMemoDialog onClose={() => setDialog(null)} projectId={dialog.projectId} projectName={dialog.projectName} ownerId={dialog.ownerId} />}
    </QuickMemoContext.Provider>
  )
}

function QuickMemoDialog({ onClose, projectId, projectName, ownerId }: { onClose: () => void; projectId?: string; projectName?: string; ownerId?: string }) {
  useEffect(() => {
    if (!ownerId) return
    const { data } = createSupabaseBrowserClient().auth.onAuthStateChange((_event, session) => {
      if (session?.user?.id !== ownerId) onClose()
    })
    return () => data.subscription.unsubscribe()
  }, [ownerId, onClose])
  const [text, setText] = useState("")
  const [query, setQuery] = useState("")
  const [memos, setMemos] = useState<MemoRecord[]>([])
  const [loaded, setLoaded] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [queuedNotice, setQueuedNotice] = useState<string | null>(null)
  const [readingId, setReadingId] = useState<string | null>(null)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const mutationGenRef = useRef(0)
  const fetchSeqRef = useRef(0)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const dialogRef = useRef<HTMLElement>(null)
  const visible = useMemo(() => filterQuickMemos(memos, query), [memos, query])
  const groups = useMemo(() => groupQuickMemos(visible), [visible])
  const reading = visible.find((memo) => memo.id === readingId) ?? memos.find((memo) => memo.id === readingId) ?? null
  const hasDraft = text.trim().length > 0

  const loadMemos = useCallback(async (): Promise<void> => {
    setLoaded(false)
    setLoadError(null)
    const seq = ++fetchSeqRef.current
    let baseGen = mutationGenRef.current
    for (;;) {
      try {
        const data = await fetchMemos()
        if (seq !== fetchSeqRef.current) {
          // A newer fetch already started (e.g. after an outbox flush). Its
          // result wins, so this older response must never overwrite it.
          return
        }
        if (mutationGenRef.current !== baseGen) {
          // A save/delete landed while this response was in flight. Refetch a
          // consistent view instead of letting the stale list rewind it.
          baseGen = mutationGenRef.current
          continue
        }
        setMemos(data)
        setLoadError(null)
        setLoaded(true)
        return
      } catch {
        if (seq !== fetchSeqRef.current) return
        console.error("[quick-memo] failed to load")
        setLoadError("メモを読み込めませんでした")
        setLoaded(true)
        return
      }
    }
  }, [])

  useEffect(() => {
    // Populating the list on mount is intentional async set-state-in-effect.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadMemos()
  }, [loadMemos])

  useEffect(() => {
    const onFlushed = () => {
      void (async () => {
        const userId = await readFreshBrowserSessionUserId()
        if (!userId) return
        const pendingMemos = (await listOutbox(userId)).filter((item) => item.path.includes("/memos"))
        // Show whatever actually landed on the server; the input text being
        // typed next is untouched either way.
        void loadMemos()
        if (pendingMemos.length === 0) {
          setQueuedNotice(null)
        } else {
          setQueuedNotice("まだ送信されていないメモがあります。オンライン復帰時に再送します")
        }
      })()
    }
    window.addEventListener(OUTBOX_FLUSHED_EVENT, onFlushed)
    return () => window.removeEventListener(OUTBOX_FLUSHED_EVENT, onFlushed)
  }, [loadMemos])

  useEffect(() => {
    textareaRef.current?.focus()
    const frame = requestAnimationFrame(() => textareaRef.current?.focus())
    return () => cancelAnimationFrame(frame)
  }, [])

  useEffect(() => {
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = "hidden"
    return () => {
      document.body.style.overflow = previousOverflow
    }
  }, [])

  useEffect(() => {
    const root = dialogRef.current

    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault()
        if (confirmDelete) {
          setConfirmDelete(false)
          return
        }
        if (readingId) {
          setReadingId(null)
          return
        }
        onClose()
        return
      }

      if (event.key !== "Tab" || !root) return
      const focusable = Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
        (element) => element.getClientRects().length > 0,
      )
      if (focusable.length === 0) return
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }

    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [confirmDelete, onClose, readingId])

  const handleSave = async () => {
    const memoText = text.trim()
    if (!memoText || submitting) return
    setSubmitting(true)
    setSaveError(null)
    // Only drop the input that was actually sent: text typed while this save
    // was in flight belongs to the next memo and must be kept.
    const clearSentText = () => setText((current) => (current.trim() === memoText ? "" : current))
    try {
      const created = await createMemo({ memo_text: memoText, mode: "quick", ...(projectId ? { project_id: projectId } : {}) }, ownerId)
      mutationGenRef.current += 1
      setMemos((current) => [created, ...current])
      clearSentText()
      setQueuedNotice(null)
      textareaRef.current?.focus()
    } catch (error) {
      if (error instanceof QueuedOfflineError) {
        clearSentText()
        setQueuedNotice("オフラインのため送信待ちにしました。オンライン復帰時に送信します")
        textareaRef.current?.focus()
      } else {
        console.error("[quick-memo] failed to save")
        setSaveError("保存できませんでした。ネットワークを確認して、もう一度お試しください。")
      }
    } finally {
      setSubmitting(false)
    }
  }

  const handleDelete = async () => {
    if (!reading || deleting) return
    setDeleting(true)
    setSaveError(null)
    try {
      await deleteMemo(reading.id)
      mutationGenRef.current += 1
      setMemos((current) => current.filter((memo) => memo.id !== reading.id))
      setConfirmDelete(false)
      setReadingId(null)
    } catch {
      console.error("[quick-memo] failed to delete")
      setSaveError("削除できませんでした。ネットワークを確認して、もう一度お試しください。")
    } finally {
      setDeleting(false)
    }
  }

  return (
    <div className="fixed inset-0 z-[100] flex items-end justify-center bg-black/55 p-3 backdrop-blur-sm sm:items-center sm:p-6">
      <button
        aria-label="クイックメモを閉じる"
        className="absolute inset-0 cursor-default"
        onClick={() => {
          if (confirmDelete) return
          onClose()
        }}
        type="button"
      />
      <section
        aria-describedby="quick-memo-description"
        aria-labelledby="quick-memo-title"
        aria-modal="true"
        className="relative flex max-h-[min(88vh,720px)] w-full max-w-xl flex-col overflow-hidden rounded-t-2xl border border-border-default bg-card shadow-2xl shadow-black/40 sm:rounded-2xl"
        ref={dialogRef}
        role="dialog"
      >
        <div className="flex items-start justify-between gap-3 border-b border-border-default px-5 py-4">
          <div className="min-w-0 flex-1">
            <p className="font-mono text-xs font-semibold uppercase tracking-[0.16em] text-text-muted">メモ</p>
            <h2 className="mt-1 text-lg font-semibold text-text-primary" id="quick-memo-title">
              {confirmDelete ? "このメモを削除しますか？" : "クイックメモ"}
            </h2>
            <p className="mt-1 text-xs leading-5 text-text-muted [overflow-wrap:anywhere]" id="quick-memo-description">
              {confirmDelete
                ? "このメモだけを消します。タスクやプロジェクトは変わりません。"
                : reading
                  ? "読み返して、必要なら消します。"
                  : projectId ? `${projectName ? `「${projectName}」` : "このプロジェクト"}のメモとして保存します。` : "書く・検索する・読み返すだけです。"}
            </p>
          </div>
          <button
            aria-label="閉じる"
            className="grid h-11 w-11 place-items-center rounded-lg text-text-muted transition-colors hover:bg-hover hover:text-text-primary md:h-9 md:w-9"
            onClick={onClose}
            type="button"
          >
            <X aria-hidden className="h-4 w-4" />
          </button>
        </div>

        {saveError && (
          <p className="border-b border-border-default px-5 py-3 text-sm text-status-failed" role="alert">
            {saveError}
          </p>
        )}

        {queuedNotice && (
          <p className="border-b border-border-default bg-primary px-5 py-3 text-sm text-text-secondary" role="status">
            {queuedNotice}
          </p>
        )}

        {confirmDelete && reading ? (
          <div className="px-5 py-5">
            <p className="whitespace-pre-wrap text-sm leading-6 text-text-secondary">{reading.memo_text}</p>
            <div className="mt-6 flex justify-end gap-2">
              <button
                className="inline-flex h-11 items-center rounded-lg border border-border-default px-4 text-sm font-semibold text-text-secondary hover:bg-hover hover:text-text-primary md:h-10"
                onClick={() => setConfirmDelete(false)}
                type="button"
              >
                キャンセル
              </button>
              <button
                className="inline-flex h-11 items-center rounded-lg border border-status-failed/30 px-4 text-sm font-semibold text-status-failed hover:bg-status-failed/10 disabled:opacity-50 md:h-10"
                disabled={deleting}
                onClick={() => void handleDelete()}
                type="button"
              >
                {deleting ? "削除中..." : "削除する"}
              </button>
            </div>
          </div>
        ) : reading ? (
          <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
            <button
              className="inline-flex min-h-11 min-w-11 items-center justify-center gap-1 text-xs font-semibold text-text-secondary hover:text-text-primary md:min-h-0 md:min-w-0"
              onClick={() => setReadingId(null)}
              type="button"
            >
              <ArrowLeft aria-hidden className="h-3.5 w-3.5" />
              一覧へ戻る
            </button>
            <p className="mt-4 whitespace-pre-wrap text-sm leading-7 text-text-primary">{reading.memo_text}</p>
            <time className="mt-4 block text-xs tabular-nums text-text-muted">
              {formatMemoTimestamp(reading.created_at)}
            </time>
            <button
              className="mt-6 inline-flex min-h-11 min-w-11 items-center justify-center text-xs font-semibold text-status-failed hover:underline md:min-h-0 md:min-w-0"
              onClick={() => setConfirmDelete(true)}
              type="button"
            >
              このメモを削除
            </button>
          </div>
        ) : (
          <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
            <textarea
              className="min-h-36 w-full resize-y rounded-lg border border-border-default bg-primary p-4 text-base leading-6 md:text-sm text-text-primary outline-none transition-colors placeholder:text-text-muted focus:border-brand/60 focus:ring-2 focus:ring-brand/20"
              onChange={(event) => setText(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                  event.preventDefault()
                  void handleSave()
                }
              }}
              placeholder="気づき、アイデア、リンク、あとで考えたいこと…"
              ref={textareaRef}
              value={text}
            />
            <div className="mt-3 flex items-center justify-between gap-3">
              <span className="text-xs text-text-muted">⌘/Ctrl + Enter で保存</span>
              <button
                className="inline-flex h-11 items-center justify-center rounded-xl bg-brand px-5 text-sm font-semibold text-brand-foreground transition-colors hover:bg-brand-hover disabled:cursor-not-allowed disabled:opacity-50"
                disabled={!hasDraft || submitting}
                onClick={() => void handleSave()}
                type="button"
              >
                {submitting ? <Loader2 aria-hidden className="h-4 w-4 animate-spin" /> : null}
                {submitting ? "保存中..." : "保存する"}
              </button>
            </div>

            <div className="mt-6 border-t border-border-default pt-4">
              <label className="relative block">
                <Search aria-hidden className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-text-muted" />
                <input
                  className="h-11 w-full rounded-lg border border-border-default bg-primary pl-9 pr-3 md:h-10 text-sm text-text-primary outline-none placeholder:text-text-muted focus:border-brand/60"
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder="メモを検索"
                  type="search"
                  value={query}
                />
              </label>
              {!loaded ? (
                <p className="mt-4 text-sm text-text-muted">メモを読み込み中…</p>
              ) : loadError ? (
                <div className="mt-4 flex flex-wrap items-center gap-3">
                  <p className="text-sm text-status-failed">{loadError}</p>
                  <button
                    className="inline-flex min-h-11 min-w-11 items-center justify-center text-sm font-semibold text-brand hover:underline md:min-h-0 md:min-w-0"
                    onClick={() => void loadMemos()}
                    type="button"
                  >
                    再試行
                  </button>
                </div>
              ) : visible.length === 0 ? (
                <p className="mt-4 text-sm text-text-muted">
                  {query.trim() ? "一致するメモはありません。" : "まだメモはありません。"}
                </p>
              ) : (
                <div className="mt-4 space-y-4">
                  {groups.map((group) => (
                    <section key={group.label}>
                      <p className="text-xs font-semibold text-text-muted">{group.label}</p>
                      <ul className="mt-1 divide-y divide-border-default">
                        {group.memos.map((memo) => (
                          <li key={memo.id}>
                            <button
                              className="flex min-h-14 w-full items-start gap-3 py-3 text-left outline-none hover:text-brand focus-visible:ring-2 focus-visible:ring-brand/40"
                              onClick={() => setReadingId(memo.id)}
                              type="button"
                            >
                              <span className="min-w-0 flex-1">
                                <span className="line-clamp-2 text-sm leading-6 text-text-primary">{memo.memo_text}</span>
                              </span>
                              <time className="shrink-0 text-xs tabular-nums text-text-muted">
                                {formatMemoTimestamp(memo.created_at)}
                              </time>
                            </button>
                          </li>
                        ))}
                      </ul>
                    </section>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </section>
    </div>
  )
}
