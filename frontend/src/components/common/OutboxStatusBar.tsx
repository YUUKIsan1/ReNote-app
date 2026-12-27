"use client"

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { usePathname } from "next/navigation"
import { Drawer } from "@heroui/react/drawer"
import { AlertTriangle, ChevronRight, CloudUpload, Copy, RotateCcw, Trash2, WifiOff } from "lucide-react"
import { listOutbox, updateFailedOutbox, type OutboxItem } from "@/lib/pwa/outbox"
import {
  loadConflict,
  getSendingOutboxId,
  flushUserOutbox,
  notifyOutboxChanged,
  OUTBOX_CHANGED_EVENT,
  OUTBOX_FLUSHED_EVENT,
} from "@/lib/pwa/outbox-sync"
import {
  OFFLINE_BANNER_TEXT,
  outboxCountLabel,
  outboxItemText,
  shouldResetOutboxView,
  summarizeOutbox,
} from "@/lib/pwa/outbox-status"
import { readFreshBrowserSessionUserId } from "@/lib/api/client"
import { CACHE_NOTICE, rebaseConflict, type CacheNotice, type ServerVersion } from "@/lib/pwa/offline-views"
import { useIsOffline } from "@/lib/pwa/online-status"
import { isShelllessPath } from "@/lib/app-shell-paths"
import { createSupabaseBrowserClient } from "@/lib/supabase/client"

/**
 * オフラインの帯と、送信待ち（outbox）の件数・一覧。
 * - placement="inline": AppShell のヘッダーの下に流し込む（ヘッダーと safe-area を隠さない）。
 * - placement="fixed": AppShell がないページ（ログインなど）だけで、safe-area の下に出す。
 *
 * アカウントの安全性（旧 OutboxFailedNotice と同じ）: 一覧は今のセッションの userId のものだけを読み、
 * 操作の直前にも持ち主を確かめる。サインアウト時の clearOutboxForUser の動きは変えない。
 */
export function OutboxStatusBar({ placement }: { placement: "inline" | "fixed" }) {
  const pathname = usePathname()
  const shellless = isShelllessPath(pathname ?? "")
  if (placement === "fixed" ? !shellless : shellless) return null
  return <OutboxStatusBarInner key={pathname} placement={placement} />
}

function OutboxStatusBarInner({ placement }: { placement: "inline" | "fixed" }) {
  const isOffline = useIsOffline()
  const [notice, setNotice] = useState<CacheNotice | null>(null)
  const cachedAt = notice?.savedAt
  const [items, setItems] = useState<OutboxItem[]>([])
  const [sendingId, setSendingId] = useState<number | null>(null)
  const [open, setOpen] = useState(false)
  const [copiedId, setCopiedId] = useState<number | null>(null)
  const supabaseRef = useRef<ReturnType<typeof createSupabaseBrowserClient> | null>(null)
  const supabase = () => (supabaseRef.current ??= createSupabaseBrowserClient())
  const readGenRef = useRef(0)

  // 一覧に出している行の持ち主。アカウントが変わったら、読み直しを待たずに行を消す。
  const ownerRef = useRef<string | null>(null)

  // review: getSession() を直接待つと、期限切れのセッションをオフラインで
  // refresh しようとして止まる。オフラインなら保存済みのセッションを読み、
  // オンラインでもタイムアウト付きで読む既存の経路を使う。
  const currentUserId = useCallback(() => readFreshBrowserSessionUserId(), [])

  const clearView = useCallback(() => {
    readGenRef.current += 1
    ownerRef.current = null
    setNotice(null)
    setItems([])
    setSendingId(null)
    setOpen(false)
  }, [])

  const reload = useCallback(async () => {
    const gen = ++readGenRef.current
    const userId = await currentUserId()
    if (readGenRef.current !== gen) return
    let next: OutboxItem[] = []
    try {
      next = userId ? await listOutbox(userId) : []
    } catch {
      next = []
    }
    // 読んでいる間に別の読み直しやアカウント切り替えがあれば、結果を捨てる。
    if (readGenRef.current !== gen) return
    ownerRef.current = userId
    setItems(next.filter((item) => item.userId === userId))
    setSendingId(getSendingOutboxId())
    // 全部なくなったらシートを閉じる（次の送信待ちで勝手に開かないように）。
    if (next.length === 0) setOpen(false)
  }, [currentUserId])

  useEffect(() => {
    // 初回の一覧読み込み（setState は await のあと）。旧 OutboxFailedNotice と同じ扱い。
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void reload()
    const onChange = () => void reload()
    const onStorage = (event: StorageEvent) => {
      if (event.key === OUTBOX_FLUSHED_EVENT && event.newValue === "1") void reload()
    }
    const onOnline = () => {
      setNotice(null)
      void reload()
    }
    const onCache = (event: Event) => {
      const { detail } = event as CustomEvent<CacheNotice>
      if (detail.savedAt) setNotice(detail)
      else setNotice(current => current?.resource === detail.resource ? null : current)
    }
    window.addEventListener(CACHE_NOTICE, onCache)
    window.addEventListener(OUTBOX_FLUSHED_EVENT, onChange)
    window.addEventListener(OUTBOX_CHANGED_EVENT, onChange)
    window.addEventListener("storage", onStorage)
    window.addEventListener("online", onOnline)
    const { data: authListener } = supabase().auth.onAuthStateChange((_event, session) => {
      // サインアウト・別アカウントへの切り替えでは、前の人の行・送信中表示・シートを先に消す。
      if (shouldResetOutboxView(ownerRef.current, session?.user?.id ?? null)) clearView()
      void reload()
    })
    return () => {
      readGenRef.current += 1
      window.removeEventListener(CACHE_NOTICE, onCache)
      window.removeEventListener(OUTBOX_FLUSHED_EVENT, onChange)
      window.removeEventListener(OUTBOX_CHANGED_EVENT, onChange)
      window.removeEventListener("storage", onStorage)
      window.removeEventListener("online", onOnline)
      authListener.subscription.unsubscribe()
    }
  }, [clearView, reload])

  const summary = useMemo(() => summarizeOutbox(items, sendingId), [items, sendingId])
  const countLabel = outboxCountLabel(summary)
  if (!isOffline && !countLabel && !cachedAt) return null

  const guardOwner = async (item: OutboxItem): Promise<boolean> => {
    if ((await currentUserId()) === item.userId) return true
    await reload()
    return false
  }
  const findItem = (id: number) => items.find((item) => item.id === id)

  const copyItem = async (id: number) => {
    const item = findItem(id)
    if (!item || !(await guardOwner(item))) return
    try {
      await navigator.clipboard.writeText(outboxItemText(item))
      setCopiedId(id)
      window.setTimeout(() => setCopiedId((current) => (current === id ? null : current)), 2000)
    } catch {
      // クリップボードが使えない環境では何もしない。
    }
  }
  const handleFailure = async (item: OutboxItem, action: "retry" | "discard") => {
    if (!(await guardOwner(item))) return
    const changed = await updateFailedOutbox(item, action)
    // Also refresh stale rows when another tab has already acted on them.
    notifyOutboxChanged()
    if (changed && action === "retry") void flushUserOutbox()
  }

  const hasFailed = summary.failed + summary.conflicts > 0
  const tone = hasFailed ? "bg-status-failed/10 text-status-failed" : "bg-surface text-text-secondary"
  const positionClass =
    placement === "fixed"
      ? "fixed inset-x-0 top-0 z-[200] pt-[env(safe-area-inset-top)] shadow-md"
      : "relative z-30 shrink-0 border-b border-border-default"
  const Icon = isOffline ? WifiOff : hasFailed ? AlertTriangle : CloudUpload

  return (
    <div aria-live="polite" className={`${positionClass} ${tone} print:hidden`} role="status">
      <div className="mx-auto flex min-h-11 max-w-5xl items-center gap-2 px-4 py-1.5 text-xs">
        <Icon aria-hidden className="h-4 w-4 shrink-0" />
        <span className="min-w-0 flex-1 leading-5">
          {cachedAt ? `オフラインのため、最後に読み込んだ内容を表示しています（${new Date(cachedAt).toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit" })}時点）`
            : isOffline ? OFFLINE_BANNER_TEXT : hasFailed ? "未同期の変更を確認してください" : "端末に保存しました"}
          {summary.sending > 0 && " 同期中…"}
        </span>
        {countLabel ? (
          <Drawer isOpen={open} onOpenChange={setOpen}>
            <Drawer.Trigger className="inline-flex min-h-11 max-w-[46%] shrink-0 items-center gap-1 rounded-md px-2 text-xs font-semibold underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-brand/40">
              {countLabel}
              <ChevronRight aria-hidden className="h-4 w-4" />
            </Drawer.Trigger>
            <Drawer.Backdrop variant="blur">
              <Drawer.Content placement="bottom">
                <Drawer.Dialog className="max-h-[80dvh] border-t border-border-default bg-overlay pb-[max(1rem,env(safe-area-inset-bottom))] text-overlay-foreground shadow-2xl">
                  <Drawer.Handle />
                  <Drawer.CloseTrigger aria-label="送信待ちの一覧を閉じる" />
                  <Drawer.Header className="px-5 pb-2 pt-2">
                    <Drawer.Heading className="text-lg font-semibold">送信待ち</Drawer.Heading>
                    <p className="mt-1 text-xs text-text-muted">
                      この端末に保存しています。オンラインに戻ると、上から順に送信します。
                    </p>
                    <button className="action-secondary mt-2 min-h-11" type="button" disabled={isOffline || sendingId !== null || !summary.waiting} onClick={() => void flushUserOutbox()}>
                      {sendingId !== null ? "同期中…" : "今すぐ同期"}
                    </button>
                  </Drawer.Header>
                  <Drawer.Body className="overflow-y-auto px-4 pb-2">
                    <ul className="space-y-2">
                      {summary.rows.map((row, index) => (
                        <li className="rounded-lg border border-border-default bg-card p-3 text-sm" key={items[index].idempotencyKey}>
                          <div className="flex items-center gap-2">
                            <span className="font-semibold text-text-primary">{row.label}</span>
                            <span
                              className={`rounded px-1.5 py-0.5 text-[11px] font-semibold ${
                                row.status === "failed"
                                  ? "bg-status-failed/10 text-status-failed"
                                  : row.status === "sending"
                                    ? "bg-brand/10 text-brand"
                                    : "bg-hover text-text-muted"
                              }`}
                            >
                              {row.statusLabel}
                            </span>
                          </div>
                          <p className="mt-1 break-all text-text-secondary">{row.preview || "（本文なし）"}</p>
                          {row.status === "conflict" && <ConflictReview item={items[index]} guard={guardOwner}
                            copy={() => copyItem(row.id)} copied={copiedId === row.id} discard={() => handleFailure(items[index], "discard")} />}
                          {row.status === "failed" ? (
                            <div className="mt-2 flex flex-wrap gap-2">
                              <button className="action-secondary min-h-11" onClick={() => void handleFailure(items[index], "retry")} type="button">
                                <RotateCcw aria-hidden className="h-3.5 w-3.5" />
                                再送
                              </button>
                              <button className="action-secondary min-h-11" onClick={() => void copyItem(row.id)} type="button">
                                <Copy aria-hidden className="h-3.5 w-3.5" />
                                {copiedId === row.id ? "コピーしました" : "本文をコピー"}
                              </button>
                              <button className="action-danger min-h-11" onClick={() => void handleFailure(items[index], "discard")} type="button">
                                <Trash2 aria-hidden className="h-3.5 w-3.5" />
                                削除
                              </button>
                            </div>
                          ) : null}
                        </li>
                      ))}
                    </ul>
                  </Drawer.Body>
                </Drawer.Dialog>
              </Drawer.Content>
            </Drawer.Backdrop>
          </Drawer>
        ) : null}
      </div>
    </div>
  )
}

function ConflictReview({ item, guard, copy, copied, discard }: {
  item: OutboxItem
  guard: (item: OutboxItem) => Promise<boolean>
  copy: () => Promise<void>
  copied: boolean
  discard: () => Promise<void>
}) {
  const [latest, setLatest] = useState<ServerVersion>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)
  async function review(overwrite: boolean) {
    if (busy) return
    setBusy(true)
    setError(false)
    try {
      if (!await guard(item)) return
      if (overwrite && latest) {
        if (!window.confirm("表示した最新版を自分の変更で上書きしますか？")) return
        await rebaseConflict(item, latest)
        notifyOutboxChanged()
        await flushUserOutbox()
      } else {
        setLatest(undefined)
        const version = await loadConflict(item)
        if (await guard(item)) setLatest(version)
      }
    } catch {
      setError(true)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="mt-2 grid min-w-0 gap-2">
      <button type="button" className="action-secondary min-h-11" disabled={busy} onClick={() => void review(false)}>最新を読み直す</button>
      {error && <p role="alert">同期できません。接続と最新の内容を確認してください。</p>}
      {latest && <>
        <strong>サーバーの最新</strong>
        <p className="max-h-44 overflow-auto whitespace-pre-wrap break-all">{latest.text}</p>
        <strong>自分の変更</strong>
        <p className="max-h-44 overflow-auto whitespace-pre-wrap break-all">{outboxItemText(item)}</p>
        <button type="button" className="action-primary min-h-11" disabled={busy} onClick={() => void review(true)}>自分の変更で上書き</button>
        <button type="button" className="action-secondary min-h-11" onClick={() => setLatest(undefined)}>手元に残す</button>
        <button type="button" className="action-danger min-h-11" onClick={() => {
          if (window.confirm("この端末の変更を破棄しますか？")) void discard()
        }}>自分の変更を破棄</button>
      </>}
      <button type="button" className="action-secondary min-h-11" onClick={() => void copy()}>{copied ? "コピーしました" : "自分の変更をコピー"}</button>
    </div>
  )
}
