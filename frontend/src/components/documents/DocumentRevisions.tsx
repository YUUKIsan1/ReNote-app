"use client"

import { useEffect, useMemo, useRef, useState } from "react"
import { ArrowLeft, ChevronRight, History } from "lucide-react"
import { ActionLabel, RetryLabel } from "@/components/common/ActionFeedback"
import { useConfirmDialog } from "@/components/common/ConfirmDialogProvider"
import { ApiException } from "@/lib/api/client"
import {
  fetchDocumentRevision, fetchDocumentRevisions, restoreDocumentRevision,
  type RevisionComparison, type RevisionSummary,
} from "@/lib/api/documents"
import { revisionDiff, type DiffLine } from "@/lib/documents/revision-diff"
import { useIsOffline } from "@/lib/pwa/online-status"

const sources = { manual: "手動", bot: "Bot追記", sync: "同期", restore: "復元前" }
const date = new Intl.DateTimeFormat("ja-JP", {
  timeZone: "Asia/Tokyo", dateStyle: "medium", timeStyle: "medium",
})

function RevisionStamp({ item }: { item: Pick<RevisionSummary, "source" | "created_at"> }) {
  return <span className="flex flex-wrap items-center gap-2 text-xs text-text-secondary">
    <time dateTime={item.created_at}>{date.format(new Date(item.created_at))}</time>
    <span className="rounded-md bg-brand-muted px-2 py-1 font-medium text-brand">{sources[item.source]}</span>
  </span>
}

function Changes({ lines }: { lines: DiffLine[] }) {
  return <div className="overflow-hidden rounded-lg border border-border-default bg-card text-sm">
    {lines.map(({ text, sign }, index) => (
      <div key={index} className={`flex gap-2 px-3 py-1.5 ${sign === "−" ? "bg-status-failed/10 text-status-failed"
        : sign === "＋" ? "bg-brand-muted text-brand" : "text-text-secondary"}`}>
        <span className="w-4 shrink-0 font-bold">{sign}</span>
        <span className="min-w-0 whitespace-pre-wrap [overflow-wrap:anywhere]">{text}</span>
      </div>
    ))}
  </div>
}

type Props = { id: string; owner: string; onBack: () => void; refresh: () => void }

export function DocumentRevisions({ id, owner, onBack, refresh }: Props) {
  const [items, setItems] = useState<RevisionSummary[]>()
  const [detail, setDetail] = useState<RevisionComparison>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const [reload, setReload] = useState(0)
  const offline = useIsOffline()
  const confirm = useConfirmDialog()
  const request = useRef<AbortController | null>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const lines = useMemo(() => detail ? revisionDiff(detail.revision.excerpt, detail.current.excerpt) : [], [detail])

  useEffect(() => {
    const controller = new AbortController()
    request.current = controller
    fetchDocumentRevisions(id, owner, controller.signal).then(data => {
      if (!controller.signal.aborted) setItems(data.revisions)
    }).catch(() => {
      if (!controller.signal.aborted) setError("変更履歴を取得できませんでした。")
    })
    return () => { request.current = null; controller.abort() }
  }, [id, owner, reload])

  useEffect(() => { heading.current?.focus() }, [detail])

  async function compare(item: RevisionSummary) {
    const signal = request.current?.signal
    if (!signal || busy) return
    setBusy(true)
    setError("")
    try {
      const data = await fetchDocumentRevision(id, item.id, owner, signal)
      if (!signal.aborted) setDetail(data)
    } catch {
      if (!signal.aborted) setError("この版を取得できませんでした。変更履歴を再読み込みしてください。")
    } finally {
      if (!signal.aborted) setBusy(false)
    }
  }

  async function restore() {
    if (!detail || busy || offline || error) return
    const ok = await confirm({
      title: "この版に戻しますか？",
      description: "今の内容は変更履歴に残るので、あとで戻せます。",
      confirmLabel: "この版に戻す",
      tone: "default",
    })
    if (!ok || !request.current || navigator.onLine === false) return
    setBusy(true)
    try {
      await restoreDocumentRevision(id, detail.revision.id, owner, detail.current.updated_at)
      if (request.current) refresh()
    } catch (failure) {
      if (!request.current) return
      setError(failure instanceof ApiException && failure.status === 409
        ? "別の端末で更新されています。再読み込みしてください。" : "復元できませんでした。もう一度読み込んでください。")
      setBusy(false)
    }
  }

  return (
    <section className="mx-auto w-full min-w-0 max-w-2xl space-y-4 px-3 py-4 text-text-primary" aria-label="変更履歴">
      <button type="button" disabled={busy} className="inline-flex min-h-11 items-center gap-2 text-sm text-text-secondary"
        onClick={() => { if (detail) { setDetail(undefined); setError("") } else onBack() }}>
        <ArrowLeft aria-hidden className="size-4" />{detail ? "変更履歴に戻る" : "ドキュメントに戻る"}
      </button>
      <h2 ref={heading} tabIndex={-1} className="flex items-center gap-2 text-lg font-bold outline-none">
        <History aria-hidden className="size-5 text-brand" />{detail ? "現在の内容と比較" : "変更履歴"}
      </h2>
      {error && <div role="alert" className="space-y-2 text-sm text-status-failed">
        <p>{error}</p>
        <button type="button" className="action-secondary" onClick={() => {
          if (detail) { refresh(); return }
          setError("")
          setItems(undefined)
          setReload(n => n + 1)
        }}>{detail ? "再読み込み" : <RetryLabel />}</button>
      </div>}
      {detail ? <>
        <RevisionStamp item={detail.revision} />
        <p className="text-xs leading-5 text-text-secondary">− 戻すと復活する行　＋ 戻すと消える行</p>
        {detail.current.title !== detail.revision.title && <>
          <h3 className="text-sm font-semibold">タイトル</h3>
          <Changes lines={[{ sign: "−", text: detail.revision.title }, { sign: "＋", text: detail.current.title }]} />
        </>}
        <h3 className="text-sm font-semibold">本文</h3>
        {lines.length ? <Changes lines={lines} /> : <p className="text-sm text-text-secondary">本文に変更はありません</p>}
        <div className="sticky bottom-0 space-y-2 rounded-lg bg-card p-2">
          {offline && <p className="text-xs text-text-secondary">オンラインに戻ると復元できます。</p>}
          <button type="button" className="action-primary w-full" disabled={busy || offline || Boolean(error)}
            onClick={() => void restore()}>
            <ActionLabel busy={busy} pendingText="復元中…">この版に戻す</ActionLabel>
          </button>
        </div>
      </> : <>
        {(!items || busy) && !error && <p role="status" className="text-sm text-text-secondary">読み込み中…</p>}
        {items?.length === 0 && <p className="text-sm text-text-secondary">まだ変更履歴はありません</p>}
        {items?.map(item => (
          <button type="button" key={item.id} disabled={busy} onClick={() => void compare(item)}
            className="flex w-full min-w-0 items-center gap-2 rounded-xl border border-border-default bg-card p-3 text-left hover:bg-hover">
            <span className="min-w-0 flex-1 space-y-1">
              <RevisionStamp item={item} />
              <span className="block truncate text-sm font-semibold">{item.title}</span>
              <span className="line-clamp-2 text-xs text-text-secondary [overflow-wrap:anywhere]">{item.excerpt_preview}</span>
            </span>
            <ChevronRight aria-hidden className="size-4 shrink-0 text-text-muted" />
          </button>
        ))}
      </>}
    </section>
  )
}
