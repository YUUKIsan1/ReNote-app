"use client"

import { AppSummary } from "@/components/assistant/AppAI"
import { SheetOwner as PrivateOwner } from "@/components/sheets/SheetOwner"
import { ContentProtection, useProtectionExpiry } from "@/components/security/ContentProtection"

import { ActionLabel, RetryLabel } from "@/components/common/ActionFeedback"
import Link from "next/link"
import { useParams, useRouter } from "next/navigation"
import { useEffect, useEffectEvent, useMemo, useReducer, useRef, useState, type RefObject } from "react"
import {
  ArrowLeft,
  Clock,
  Pencil,
  FileText,
  ListChecks,
  Send,
  Sparkles,
  Trash2,
  X,
} from "lucide-react"
import {
  deleteMemo,
  delegateMemo,
  fetchMemo,
  updateMemo,
  type MemoRecord,
} from "@/lib/api/memos"
import { subscribeMemoInvalidations } from "@/lib/memos/memo-invalidation"
import { formatMemoTimestamp } from "@/lib/memos/quick-memos"
import { ApiException } from "@/lib/api/client"
import { dropVisitedEntity, recordEntityVisit } from "@/lib/last-visited"
import { trackProjectRevisited } from "@/lib/product-events"
import { taskPostCreatePath } from "@/lib/tasks/post-create-navigation"
import { assignChannels, removeChannel } from "@/lib/api/channels"
import type { DashboardMemo } from "@/types/dashboard"
import { ChannelBadge } from "@/components/channels/ChannelBadge"
import { ChannelPicker } from "@/components/channels/ChannelPicker"
import { MemoComments } from "@/components/memos/MemoComments"
import { useConfirmDialog } from "@/components/common/ConfirmDialogProvider"
import { PageLoading } from "@/components/common/PageLoading"

function fallbackSuggestion(memo: DashboardMemo) {
  return {
    suggested_title: memo.ai_suggestion?.suggested_title ?? memo.memo_text.slice(0, 36),
    suggested_delegation_type: memo.ai_suggestion?.suggested_delegation_type ?? "other",
    suggested_time_budget: memo.ai_suggestion?.suggested_time_budget ?? 30,
    proposal_text:
      memo.ai_suggestion?.proposal_text ??
      "メモをもとにした委託の下書きです。内容を確認して委託を作成してください。",
  }
}

const DELEGATION_TYPE_LABEL: Record<string, string> = {
  research: "リサーチ",
  draft: "下書き",
  code: "コード",
  review: "レビュー",
  other: "その他",
}

type PendingDraft = { original: string; text: string; editing: boolean }

export default function MemoDetailPage() {
  const { id } = useParams<{ id: string }>()
  return <PrivateOwner>{owner => <OwnedMemo key={`${owner}:${id}`} owner={owner} />}</PrivateOwner>
}

// The draft can survive a protection recheck, never an account or route change.
function OwnedMemo({ owner }: { owner: string }) {
  const [revision, refresh] = useReducer(n => n + 1, 0)
  const pendingDraftRef = useRef<PendingDraft | null>(null)
  return <MemoDetail key={revision} owner={owner} refresh={refresh} pendingDraftRef={pendingDraftRef} />
}

function MemoDetail({ refresh, owner, pendingDraftRef }: {
  refresh: () => void
  owner: string
  pendingDraftRef: RefObject<PendingDraft | null>
}) {
  const confirmDelete = useConfirmDialog()
  const params = useParams<{ id: string }>()
  const router = useRouter()
  const id = params.id
  const [memo, setMemo] = useState<MemoRecord | null>(null)
  useProtectionExpiry(memo?.unlocked_until, refresh)
  const [loading, setLoading] = useState(true)
  const [delegating, setDelegating] = useState(false)
  const [selectedChannelIds, setSelectedChannelIds] = useState<number[]>([])
  const [savingChannels, setSavingChannels] = useState(false)
  const [editing, setEditing] = useState(false)
  const [draftText, setDraftText] = useState("")
  const [savingMemo, setSavingMemo] = useState(false)
  const [deletingMemo, setDeletingMemo] = useState(false)
  const [returnTo, setReturnTo] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const suggestion = useMemo(() => (memo ? fallbackSuggestion(memo) : null), [memo])
  const canDelegate = memo?.status === "pending" || memo?.status === "suggested"
  const showDelegationPlan = !memo?.protection_enabled && (canDelegate || memo?.status === "accepted")
  const isSimpleNote = memo?.protection_enabled || memo?.status === "stored"
  const isReadOnly = Boolean(memo?.is_shared)
  const primaryChannel = memo?.channels?.[0]
  const returnedToChannel = returnTo?.startsWith("/channels/") ? returnTo : null
  const channelBackHref = returnedToChannel
  const backHref = channelBackHref ?? "/memos"
  const backLabel = channelBackHref
    ? primaryChannel
      ? `#${primaryChannel.name} へ戻る`
      : "チャンネルへ戻る"
    : "メモ一覧へ戻る"

  useEffect(() => {
    queueMicrotask(() => {
      const nextReturnTo = new URLSearchParams(window.location.search).get("return_to")
      if (nextReturnTo?.startsWith("/channels/")) {
        setReturnTo(nextReturnTo)
      }
    })
  }, [])

  useEffect(() => {
    let active = true

    // Offline copies cannot confirm current editing rights.
    fetchMemo(id, owner, pendingDraftRef.current !== null)
      .then((data) => {
        if (!active) return
        const draft = pendingDraftRef.current
        pendingDraftRef.current = null
        const restore = draft && data.id === id && !data.is_shared && !data.protection_enabled &&
          !data.locked && !data.offline_pending && data.memo_text === draft.original
        setMemo(data)
        setDraftText(restore ? draft.text : data.memo_text)
        setEditing(restore ? draft.editing : false)
        setSelectedChannelIds((data.channels ?? []).map((channel) => channel.id))
        setError(null)
        if (data.project_id) {
          recordEntityVisit(data.project_id, "memo", data.id)
          trackProjectRevisited(data.project_id)
        }
      })
      .catch((fetchError: unknown) => {
        if (!active) return
        pendingDraftRef.current = null
        if (fetchError instanceof ApiException && fetchError.status === 404) {
          dropVisitedEntity("memo", id)
        }
        console.error("[memos] failed to load memo", fetchError)
        setMemo(null)
        setError(fetchError instanceof Error ? fetchError.message : "読み込みに失敗しました")
      })
      .finally(() => {
        if (active) setLoading(false)
      })

    return () => {
      active = false
    }
  }, [id, owner, pendingDraftRef])

  const recheckProtection = useEffectEvent(() => {
    if (!memo || memo.protection_enabled || memo.locked) return
    pendingDraftRef.current = !memo.is_shared && draftText !== memo.memo_text
      ? { original: memo.memo_text, text: draftText, editing }
      : null
    refresh()
  })

  useEffect(() => subscribeMemoInvalidations(owner, ids => {
    if (ids.includes(id)) recheckProtection()
  }), [id, owner])

  async function handleDelegate() {
    if (!memo || delegating) return

    setDelegating(true)
    setError(null)

    try {
      const result = await delegateMemo(memo.id)
      router.push(taskPostCreatePath({ id: result.task.id }))
    } catch (delegateError) {
      console.error("[memos] failed to delegate memo", delegateError)
      setError("委託に失敗しました。少し時間を置いて再度試してください。")
    } finally {
      setDelegating(false)
    }
  }

  async function handleSaveMemo() {
    if (!memo || !draftText.trim() || savingMemo) return

    if (memo.protection_enabled && !navigator.onLine) { setError("保護中のメモはオフラインでは保存できません"); return }
    setSavingMemo(true)
    setError(null)

    try {
      const updated = await updateMemo(memo.id, { memo_text: draftText.trim() }, owner)
      if (!updated) return refresh()
      setMemo(updated)
      setDraftText(updated.memo_text)
      setEditing(false)
    } catch (saveError) {
      console.error("[memos] failed to update memo", saveError)
      setError("メモの保存に失敗しました。少し時間を置いて再度試してください。")
    } finally {
      setSavingMemo(false)
    }
  }

  async function handleSimpleNoteBlur() {
    if (!memo || !isSimpleNote || savingMemo) return
    const nextText = draftText.trim()
    if (!nextText || nextText === memo.memo_text) return

    await handleSaveMemo()
  }

  async function handleDeleteMemo() {
    if (!memo || deletingMemo) return
    const confirmed = await confirmDelete({
      title: "このメモを削除しますか？",
      description: "削除したメモは元に戻せません。",
    })
    if (!confirmed) return

    setDeletingMemo(true)
    setError(null)

    try {
      await deleteMemo(memo.id, owner)
      router.push("/memos")
    } catch (deleteError) {
      console.error("[memos] failed to delete memo", deleteError)
      setError("メモの削除に失敗しました。少し時間を置いて再度試してください。")
      setDeletingMemo(false)
    }
  }

  async function handleSaveChannels() {
    if (!memo || savingChannels) return

    const currentIds = (memo.channels ?? []).map((channel) => channel.id)
    const idsToAdd = selectedChannelIds.filter((id) => !currentIds.includes(id))
    const idsToRemove = currentIds.filter((id) => !selectedChannelIds.includes(id))

    setSavingChannels(true)
    setError(null)

    try {
      if (idsToAdd.length > 0) {
        await assignChannels(memo.id, idsToAdd)
      }
      await Promise.all(idsToRemove.map((channelId) => removeChannel(memo.id, channelId)))
      const updated = await fetchMemo(memo.id, owner)
      setMemo(updated)
      setSelectedChannelIds((updated.channels ?? []).map((channel) => channel.id))
    } catch (saveError) {
      console.error("[memos] failed to save memo channels", saveError)
      setError("チャンネルの保存に失敗しました。少し時間を置いて再度試してください。")
    } finally {
      setSavingChannels(false)
    }
  }

  if (loading) {
    return <PageLoading label="メモを読み込み中…" />
  }

  if (!memo || !suggestion) {
    return (
      <div className="mx-auto w-full max-w-4xl px-8 py-8">
        <Link
          href={backHref}
          className="inline-flex items-center gap-2 text-sm font-medium text-text-secondary transition-colors hover:text-text-primary"
        >
          <ArrowLeft className="h-4 w-4" />
          {backLabel}
        </Link>
        <div className="mt-8 rounded-xl border border-border-default bg-card p-10 text-center text-sm text-text-muted">
          <p role="alert">{error ?? "メモが見つかりません"}</p>
          <button className="action-secondary mt-4" type="button" onClick={refresh}><RetryLabel /></button>
        </div>
      </div>
    )
  }

  if (memo.locked) return <div className="mx-auto max-w-lg px-4 py-6">
    <Link href={backHref} className="text-sm text-text-secondary">← {backLabel}</Link>
    <ContentProtection kind="memo" owner={owner} id={memo.id} enabled lockedTitle={memo.protection_label ?? memo.memo_text} refresh={refresh} />
  </div>

  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-8 sm:px-8">
      <div className="mb-7 flex flex-wrap items-center justify-between gap-4">
        <Link
          href={backHref}
          className="inline-flex items-center gap-2 text-sm font-medium text-text-secondary transition-colors hover:text-text-primary"
        >
          <ArrowLeft className="h-4 w-4" />
          {backLabel}
        </Link>
        <div className="flex items-center gap-2">
          {isReadOnly ? (
            <span className="rounded-md border border-border-default bg-primary px-3 py-2 text-xs font-medium text-text-muted">
              閲覧のみ
            </span>
          ) : (
            <>
              {!isSimpleNote && <button
                className="action-secondary"
                onClick={() => {
                  setDraftText(memo.memo_text)
                  setEditing((value) => !value)
                }}
                type="button"
              >
                {editing ? <X className="h-4 w-4" /> : <Pencil className="h-4 w-4" />}
                {editing ? "閉じる" : "編集"}
              </button>}
              <button
                aria-busy={deletingMemo}
                className="action-danger"
                disabled={deletingMemo}
                onClick={handleDeleteMemo}
                type="button"
              >
                <ActionLabel busy={deletingMemo} pendingText="削除中…" icon={<Trash2 className="h-4 w-4" />}>削除</ActionLabel>
              </button>
            </>
          )}
        </div>
      </div>

      {!isReadOnly && !editing && !savingMemo && draftText === memo.memo_text && <ContentProtection kind="memo" owner={owner} id={memo.id} enabled={memo.protection_enabled} refresh={refresh} />}
      {!editing && !savingMemo && !memo.is_shared && !memo.offline_pending && !memo.protection_enabled && draftText === memo.memo_text &&
        <AppSummary owner={owner} kind="memo" id={memo.id} projectId={memo.project_id ?? null} />}
      <section className={isSimpleNote ? "grid gap-6" : "grid gap-6 lg:grid-cols-[minmax(0,1fr)_380px]"}>
        <article className="rounded-xl border border-border-default bg-card p-6">
          <div className="flex items-start justify-between gap-4">
            <div>
              <p className="text-[10px] font-semibold uppercase tracking-[0.18em] text-text-muted">
                {showDelegationPlan ? "Source memo" : "Note detail"}
              </p>
              <h1 className="mt-2 text-2xl font-semibold text-text-primary">
                {memo.protection_label ?? (showDelegationPlan ? "委託するメモ" : "ノート詳細")}
              </h1>
            </div>
          </div>

          {isReadOnly ? (
            <div className="mt-6 rounded-lg border border-border-default bg-primary p-5">
              <p className="whitespace-pre-wrap text-sm leading-7 text-text-primary">
                {memo.memo_text}
              </p>
            </div>
          ) : isSimpleNote ? (
            <div className="mt-6">
              <textarea
                autoFocus
                className="min-h-[520px] w-full resize-none rounded-lg border border-transparent bg-transparent p-0 text-base leading-8 text-text-primary outline-none placeholder:text-text-muted focus:border-transparent focus:ring-0"
                onBlur={handleSimpleNoteBlur}
                onChange={(event) => setDraftText(event.target.value)}
                placeholder="ここにノートを書く..."
                value={draftText}
              />
              <div className="mt-4 flex items-center justify-between gap-3 border-t border-border-default pt-4">
                <p className="text-xs text-text-muted">
                  {savingMemo ? "保存中..." : "入力後、フォーカスを外すと保存されます"}
                </p>
                <button
                  aria-busy={savingMemo}
                  className="action-primary"
                  disabled={!draftText.trim() || savingMemo || draftText.trim() === memo.memo_text}
                  onClick={handleSaveMemo}
                  type="button"
                >
                  <ActionLabel busy={savingMemo} pendingText="保存中…">保存</ActionLabel>
                </button>
              </div>
            </div>
          ) : editing ? (
            <div className="mt-6 rounded-lg border border-border-default bg-primary p-4">
              <textarea
                autoFocus
                className="min-h-44 w-full resize-none rounded-lg border border-border-default bg-card p-4 text-sm leading-7 text-text-primary outline-none transition-colors placeholder:text-text-muted focus:border-brand/60 focus:ring-2 focus:ring-brand/20"
                onChange={(event) => setDraftText(event.target.value)}
                value={draftText}
              />
              <div className="mt-3 flex justify-end gap-2">
                <button
                  className="action-secondary"
                  onClick={() => {
                    setDraftText(memo.memo_text)
                    setEditing(false)
                  }}
                  type="button"
                >
                  キャンセル
                </button>
                <button
                  aria-busy={savingMemo}
                  className="action-primary"
                  disabled={!draftText.trim() || savingMemo}
                  onClick={handleSaveMemo}
                  type="button"
                >
                  <ActionLabel busy={savingMemo} pendingText="保存中…">保存</ActionLabel>
                </button>
              </div>
            </div>
          ) : (
            <div className="mt-6 rounded-lg border border-border-default bg-primary p-5">
              <p className="whitespace-pre-wrap text-sm leading-7 text-text-primary">
                {memo.memo_text}
              </p>
            </div>
          )}

          <div className="mt-5 flex flex-wrap items-center gap-3 text-xs text-text-muted">
            {!isSimpleNote &&
              (memo.channels ?? []).map((channel) => (
                <ChannelBadge channel={channel} key={channel.id} size="sm" />
              ))}
            {!isReadOnly && !isSimpleNote && (
              <>
                <span>{memo.project_name ?? "プロジェクトなし"}</span>
                <span className="h-1 w-1 rounded-full bg-text-muted/60" />
              </>
            )}
            <span>{formatMemoTimestamp(memo.created_at)}</span>
          </div>

          {!isReadOnly && !isSimpleNote && (
            <div className="mt-6 rounded-lg border border-border-default bg-primary p-4">
              <ChannelPicker
                allowCreate={false}
                selectedIds={selectedChannelIds}
                onChange={setSelectedChannelIds}
              />
              <div className="mt-3 flex justify-end">
                <button
                  aria-busy={savingChannels}
                  className="action-primary"
                  disabled={savingChannels}
                  onClick={handleSaveChannels}
                  type="button"
                >
                  <ActionLabel busy={savingChannels} pendingText="保存中…">チャンネルを保存</ActionLabel>
                </button>
              </div>
            </div>
          )}
        </article>

        {showDelegationPlan && !isReadOnly ? (
          <aside className="rounded-xl border border-border-default bg-card p-6">
            <p className="text-[10px] font-semibold uppercase tracking-[0.18em] text-text-muted">
              委託の下書き
            </p>
            <h2 className="mt-2 text-lg font-semibold text-text-primary">
              {suggestion.suggested_title}
            </h2>
            <p className="mt-3 text-sm leading-6 text-text-secondary">
              {suggestion.proposal_text}
            </p>

            <div className="mt-5 grid gap-3">
              <PlanItem
                icon={Sparkles}
                label="委託タイプ"
                value={DELEGATION_TYPE_LABEL[suggestion.suggested_delegation_type] ?? suggestion.suggested_delegation_type}
              />
              <PlanItem
                icon={Clock}
                label="想定時間"
                value={`${suggestion.suggested_time_budget}m`}
              />
              <PlanItem
                icon={FileText}
                label="成果物"
                value="要点と次のアクション"
              />
            </div>

            <div className="mt-6 rounded-lg bg-primary p-4">
              <div className="flex items-center gap-2 text-xs font-semibold text-text-primary">
                <ListChecks className="h-4 w-4 text-text-muted" />
                委託前チェック
              </div>
              <ul className="mt-3 space-y-2 text-xs leading-5 text-text-muted">
                <li>目的が読み取れる</li>
                <li>期待する成果物がある</li>
                <li>委託として残してよい内容</li>
              </ul>
            </div>

            <button
              aria-busy={delegating}
              type="button"
              disabled={!canDelegate || delegating}
              onClick={handleDelegate}
              className="action-primary mt-6 w-full"
            >
              <ActionLabel busy={delegating} pendingText="委託中…" icon={<Send className="h-4 w-4" />}>{canDelegate ? "この内容で委託" : "委託済み"}</ActionLabel>
            </button>

            {error && (
              <p className="mt-3 rounded-lg border border-status-failed/30 bg-status-failed/10 px-3 py-2 text-xs text-status-failed">
                {error}
              </p>
            )}
          </aside>
        ) : null}
      </section>

      {!isSimpleNote && memo.can_comment !== false && <MemoComments memoId={memo.id} />}
    </div>
  )
}

function PlanItem({
  icon: Icon,
  label,
  value,
}: {
  icon: typeof Sparkles
  label: string
  value: string
}) {
  return (
    <div className="flex items-center justify-between gap-3 rounded-lg border border-border-default bg-primary px-3 py-2">
      <span className="flex items-center gap-2 text-xs text-text-muted">
        <Icon className="h-3.5 w-3.5" />
        {label}
      </span>
      <span className="truncate text-xs font-semibold text-text-primary">{value}</span>
    </div>
  )
}
