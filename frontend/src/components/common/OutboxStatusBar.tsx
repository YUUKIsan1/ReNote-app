"use client"

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { usePathname } from "next/navigation"
import { Drawer } from "@heroui/react/drawer"
import { AlertTriangle, ChevronRight, CloudUpload, Copy, RotateCcw, Trash2, WifiOff } from "lucide-react"
import { clearOutboxFailed, listOutbox, removeOutbox, type OutboxItem } from "@/lib/pwa/outbox"
import {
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
  return <OutboxStatusBarInner placement={placement} />
}

function OutboxStatusBarInner({ placement }: { placement: "inline" | "fixed" }) {
  const isOffline = useIsOffline()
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
    setItems([])
    setSendingId(null)
    setOpen(false)
  }, [])

  const reload = useCallback(async () => {
    const gen = ++readGenRef.current
    const userId = await currentUserId()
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
    window.addEventListener(OUTBOX_FLUSHED_EVENT, onChange)
    window.addEventListener(OUTBOX_CHANGED_EVENT, onChange)
    window.addEventListener("online", onChange)
    const { data: authListener } = supabase().auth.onAuthStateChange((_event, session) => {
      // サインアウト・別アカウントへの切り替えでは、前の人の行・送信中表示・シートを先に消す。
      if (shouldResetOutboxView(ownerRef.current, session?.user?.id ?? null)) clearView()
      void reload()
    })
    return () => {
      window.removeEventListener(OUTBOX_FLUSHED_EVENT, onChange)
      window.removeEventListener(OUTBOX_CHANGED_EVENT, onChange)
      window.removeEventListener("online", onChange)
      authListener.subscription.unsubscribe()
    }
  }, [clearView, reload])

  const summary = useMemo(() => summarizeOutbox(items, sendingId), [items, sendingId])
  const countLabel = outboxCountLabel(summary)
  if (!isOffline && !countLabel) return null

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
  const retryItem = async (id: number) => {
    const item = findItem(id)
    if (!item || !(await guardOwner(item))) return
    await clearOutboxFailed(id)
    notifyOutboxChanged()
    void flushUserOutbox()
  }
  const discardItem = async (id: number) => {
    const item = findItem(id)
    if (!item || !(await guardOwner(item))) return
    await removeOutbox(id)
    notifyOutboxChanged()
  }

  const hasFailed = summary.failed > 0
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
          {isOffline ? OFFLINE_BANNER_TEXT : hasFailed ? "送信できなかったものがあります。本文は端末に残っています" : "送信待ちのものを送っています"}
        </span>
        {countLabel ? (
          <Drawer isOpen={open} onOpenChange={setOpen}>
            <Drawer.Trigger className="inline-flex h-11 shrink-0 items-center gap-1 rounded-md px-2 text-xs font-semibold underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-brand/40">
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
                  </Drawer.Header>
                  <Drawer.Body className="overflow-y-auto px-4 pb-2">
                    <ul className="space-y-2">
                      {summary.rows.map((row) => (
                        <li className="rounded-lg border border-border-default bg-card p-3 text-sm" key={row.id}>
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
                          {row.status === "failed" ? (
                            <div className="mt-2 flex flex-wrap gap-2">
                              <button className="inline-flex h-11 items-center gap-1 rounded-md border border-border-default px-3 text-xs font-semibold" onClick={() => void retryItem(row.id)} type="button">
                                <RotateCcw aria-hidden className="h-3.5 w-3.5" />
                                再送
                              </button>
                              <button className="inline-flex h-11 items-center gap-1 rounded-md border border-border-default px-3 text-xs font-semibold" onClick={() => void copyItem(row.id)} type="button">
                                <Copy aria-hidden className="h-3.5 w-3.5" />
                                {copiedId === row.id ? "コピーしました" : "本文をコピー"}
                              </button>
                              <button className="inline-flex h-11 items-center gap-1 rounded-md border border-status-failed/40 px-3 text-xs font-semibold text-status-failed" onClick={() => void discardItem(row.id)} type="button">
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
