"use client"

import { tokyoDay } from "../../../../shared/task-line.ts"
import { usageNotice } from "../../../../shared/ai-usage.ts"

import { ActionLabel, RetryLabel } from "@/components/common/ActionFeedback"
import { useCallback, useContext, useEffect, useId, useRef, useState, type ComponentProps } from "react"
import Link from "./BotRequestLink"
import { BotRequestSourceStateContext } from "./BotRequestSourceStateContext"
import { DraftCheckBadge } from "./DraftCheckBadge"
import { BotConversationHistory } from "./BotConversationHistory"
import { draftCorrection, completionDeadline, localDeadlineValue, formatBotDeadlineJst, botDeadlineErrorMessage, OVERNIGHT_COPY, OVERNIGHT_NOTE_MAX_CHARS, overnightNoteLength, reissueDraft, type BotRequestMode, type BotRequestPreferences, type ConversationTurn } from "@/lib/bot/conversations"
import { Bot, Check, ChevronDown, FileText, Paperclip } from "lucide-react"
import { TASK_STATUS_LABELS } from "@/lib/tasks/standard-statuses"
import type { TaskStatus } from "@/types/task"
import { BotRequestPendingGuide } from "./BotRequestPendingGuide"
import { ApiException, apiFetchForOwner, readFreshBrowserSessionUserId } from "@/lib/api/client"
import { createSupabaseBrowserClient } from "@/lib/supabase/client"
import { botConnectionDisplayCode } from "@/lib/bot/connection-labels"
import { draftConnections, preferredBotChoice, rememberBotChoice } from "@/lib/bot/connection-selection"
import { DeferredBotRequestUi } from "./DeferredBotRequestUi"
import { isBotRequestAssigneesEnabled, isBotRequestOvernightEnabled, isBotRequestsUiEnabled } from "@/lib/launch-flags"
import { assigneeDeliveryMessage, botRequestDeadlineOptions, canRetryWake, knownWake, requestIsOpen, requestStateLabel, requestDisconnected, historyStateLabel, DISCONNECTED_GUIDE, REFERENCE_HOLD_GUIDE, REISSUED_NOTICE, wakeMessage, type WakeCode, type BotRequestPreview as Preview } from "@/lib/bot/requests"

import { BOT_INSTRUCTION_LIMIT } from "@/lib/bot/composer"
import { inspectReferenceLines, REFERENCE_EDIT_MESSAGE, stripReferenceLines, type InstructionReference } from "../../../../shared/bot-references.ts"
import { BotInstructionEditor } from "./BotInstructionEditor"
import { BotReferencePicker, type ReferenceSelection } from "./BotReferencePicker"
import { BotAgentMenu, type BotAgentPickerControl } from "./BotAgentMenu"

type SourceKind = "task" | "document"
type Operation = "create_document_draft" | "set_task_status"
type Saved = { usage_limited?: boolean; usage_day?: string; request: { id: string; state: string; source_href: string; result_href: string | null; expires_at?: string }; wake: WakeCode }
type HistoryItem = ConversationTurn & { created_by_bot?: boolean }
type HistoryPage = { requests: HistoryItem[]; truncated: boolean; latest_draft_href?: string | null }

const field = "min-h-11 w-full rounded-lg border border-border-default bg-card px-3 py-3 text-base text-text-primary outline-none focus:border-brand/60 focus:ring-2 focus:ring-brand/20"
// A reply stays on the server-confirmed parent connection. A remembered choice applies only to a new request.
function connectionFor(owner: string, preview: Preview, replyToRequestId?: string, replyConnectionId?: string) {
  if (!replyToRequestId) return preferredBotChoice(owner, preview)
  const pinned = replyConnectionId ?? ""
  return draftConnections(preview).some(item => item.id === pinned) ? pinned : ""
}

function RequestSelect(props: ComponentProps<"select">) {
  return <div className="relative mt-2"><select {...props} className={`${field} appearance-none pr-10`} /><ChevronDown aria-hidden="true" className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-text-secondary" /></div>
}

type RequestFailure = { message: string; showSettings?: boolean; emptyHistory?: boolean }

function isBotRequestNotFound(cause: unknown) {
  return cause instanceof ApiException && cause.status === 404 && cause.error.code === "not_found"
}

function isBotDisabled(cause: unknown) {
  return cause instanceof ApiException && cause.status === 503 && cause.error.code === "bot_disabled"
}

export function botHistoryFailure(cause: unknown): RequestFailure {
  if (isBotRequestNotFound(cause)) {
    return { message: "まだ表示できる履歴はありません。", emptyHistory: true, showSettings: true }
  }
  return { message: "履歴一覧を取得できませんでした。", showSettings: isBotDisabled(cause) }
}

function requestFailure(cause: unknown): RequestFailure {
  if (isBotRequestNotFound(cause) || isBotDisabled(cause)) return { message: "今はBotに依頼できません。", showSettings: true }
  return { message: messageOf(cause) }
}

function SettingsLink({ separate, primary = false }: { separate: boolean; primary?: boolean }) {
  return <Link href="/settings/bots" className={primary ? "action-primary" : "action-secondary"}
    {...(separate ? { target: "_blank", rel: "noopener noreferrer" } : {})}>
    {primary ? "Botの接続設定を開く" : "接続設定"}
  </Link>
}

// History can cover a composer with an unsent draft or a reply.
export function BotRequestNotice({ message, showSettings, emptyHistory, hasHistory, separate = true, retry, busy }: RequestFailure & {
  hasHistory?: boolean; separate?: boolean; retry?: () => void; busy?: boolean
}) {
  const empty = emptyHistory && !hasHistory
  return <div className="space-y-3 text-sm leading-6 text-text-primary">
    <p role={empty ? "status" : "alert"} className={empty ? "text-text-secondary" : undefined}>
      {emptyHistory && hasHistory ? "履歴を更新できませんでした。" : message}
    </p>
    {(showSettings || retry) && <div className="grid gap-2 sm:flex sm:flex-wrap">
      {showSettings && <SettingsLink separate={separate} primary />}
      {retry && <button type="button" className="action-secondary" disabled={busy} onClick={retry}>{empty ? "履歴を更新" : <RetryLabel />}</button>}
    </div>}
  </div>
}

function messageOf(error: unknown): string {
  if (error instanceof ApiException && error.error.code === "invalid_deadline") {
    const details = error.error.details
    const min = details && typeof details === "object" && "min_due_at" in details ? details.min_due_at : undefined
    return botDeadlineErrorMessage(typeof min === "string" ? min : undefined)
  }
  const actions: Record<string, string> = {
    pending_request_exists: "このBotへの前の依頼が完了してから、もう一度送ってください。",
    assignee_pending: "前の依頼が完了するまで、接続は変更できません。",
    assignee_unconfigured: "依頼するBotを選び直してから、依頼を保存してください。",
    assignee_conflict: "この接続では依頼を保存できません。別のBotを選んでください。",
    snapshot_too_large: "渡す内容が上限を超えています。対象を短く保存し、内容を再取得してください。",
    status_not_allowed: "この状態では変更を依頼できません。頼むことを選び直してください。",
    reply_unavailable: "この履歴には再依頼できません。同じ接続・対象の完了済み依頼か確認してください。",
    notification_unavailable: "この接続には即時通知できません。期限付きで保存するか、接続設定を確認してください。",
    reference_unavailable: "利用できない資料があります。資料を選び直してください。",
    target_unavailable: "対象を確認できません。本人所有のタスクまたはドキュメントを開き直してください。",
  }
  if (error instanceof ApiException) {
    return Object.hasOwn(actions, error.error.code) ? actions[error.error.code] : error.error.message
  }
  return "操作を完了できませんでした。接続と対象を確認して、もう一度お試しください。"
}

function useDisplayedOwner(): string | null | undefined {
  const [owner, setOwner] = useState<string | null | undefined>(undefined)
  useEffect(() => {
    if (!isBotRequestsUiEnabled()) return
    let active = true
    let receivedAuthState = false
    const supabase = createSupabaseBrowserClient()
    const { data } = supabase.auth.onAuthStateChange((_event, session) => {
      if (!active) return
      receivedAuthState = true
      setOwner(session?.user.id ?? null)
    })
    void readFreshBrowserSessionUserId().then(value => {
      if (active && !receivedAuthState) setOwner(value)
    })
    return () => {
      active = false
      data.subscription.unsubscribe()
    }
  }, [])
  return owner
}

export function BotRequestPanel({ sourceKind, sourceId, status, section: controlledSection, onSectionChange }: { sourceKind: SourceKind; sourceId: string; status?: string; section?: "request" | "history"; onSectionChange?: (section: "request" | "history") => void }) {
  const [open, setOpen] = useState(false)
  const [localSection, setLocalSection] = useState<"request" | "history">("request")
  const section = controlledSection ?? localSection
  const { blockedReason } = useContext(BotRequestSourceStateContext)
  const owner = useDisplayedOwner()
  const formKey = `${owner}:${sourceKind}:${sourceId}`
  const [draft, setDraft] = useState({ key: formKey, text: "", references: [] as InstructionReference[], revision: 0, generation: 0 })
  if (draft.key !== formKey) setDraft({ key: formKey, text: "", references: [], revision: 0, generation: draft.generation + 1 })
  if (!isBotRequestsUiEnabled()) return null
  return (
    <div className="mt-4 space-y-3">
      {blockedReason && <p role="status" className="text-sm leading-6 text-text-secondary">{blockedReason}</p>}
      <div role="group" aria-label="この項目のBot依頼" className="grid grid-cols-2 gap-2 rounded-lg border border-border-default p-1">
        {([["request", "依頼する"], ["history", "履歴一覧"]] as const).map(([value, label]) => (
          <button key={value} type="button" aria-pressed={section === value} onClick={() => { if (controlledSection === undefined) setLocalSection(value); onSectionChange?.(value) }} className={`min-h-11 rounded-md px-3 py-2 text-sm font-medium focus-visible:outline-2 focus-visible:outline-brand ${section === value ? "bg-hover text-text-primary" : "text-text-secondary hover:bg-hover"}`}>{label}</button>
        ))}
      </div>
      <div hidden={section !== "request"} className="space-y-3">
        {!open ? (
          <button className="action-secondary" disabled={Boolean(blockedReason)} onClick={() => { if (blockedReason) return; setDraft(current => ({ ...current, generation: current.generation + 1 })); setOpen(true) }} type="button">Botに頼む</button>
        ) : !owner ? (
          <p role="status" className="text-sm text-text-secondary">ログイン状態を確認しています…</p>
        ) : (
          <BotRequestForm key={`form:${formKey}:${draft.generation}`} active={section === "request"} historyInList owner={owner} sourceKind={sourceKind} sourceId={sourceId} status={status}
            instruction={draft.key === formKey ? draft.text : ""}
            referenceSelection={{ references: draft.key === formKey ? draft.references : [], onChange: references => setDraft(current => current.key === formKey && current.generation === draft.generation ? { ...current, references } : current) }}
            onInstructionChange={text => setDraft(current => current.key === formKey && current.generation === draft.generation ? { ...current, text } : current)}
            onClose={() => setOpen(false)}
            onSaved={() => setDraft(current => current.key === formKey && current.generation === draft.generation ? { ...current, text: "", references: [], revision: current.revision + 1 } : current)} />
        )}
      </div>
      <div hidden={section !== "history"}>
        {owner ? <BotRequestHistory key={`history:${formKey}`} active={section === "history"} owner={owner} sourceId={sourceId} sourceKind={sourceKind} revision={draft.key === formKey ? draft.revision : 0} /> : <p role="status" className="text-sm text-text-secondary">ログイン状態を確認しています…</p>}
      </div>
    </div>
  )
}

/** Shared composer for the global toolbar; connection settings stay in Settings. */
export function BotRequestComposer({ referenceSelection, active = true, agentPicker, showHistory = true, initialPreferences, onPreferencesChange, owner, sourceKind, sourceId, instruction, operationId, onInstructionChange, onBusyChange, onClose, onSaved, onPreviewTitle, onChangeSource }: {
  referenceSelection: ReferenceSelection
  showHistory?: boolean
  active?: boolean
  agentPicker?: BotAgentPickerControl
  initialPreferences?: BotRequestPreferences; onPreferencesChange?: (value: BotRequestPreferences) => void
  onChangeSource?: () => void
  onPreviewTitle?: (kind: SourceKind, id: string, title: string) => void
  owner: string; sourceKind: SourceKind; sourceId: string; instruction: string; operationId: string
  onInstructionChange: (text: string) => void; onBusyChange: (busy: boolean) => void
  onClose: () => void; onSaved: () => void
}) {
  const [revision, setRevision] = useState(0)
  const [mainBusy, setMainBusy] = useState(false)
  const [replyBusy, setReplyBusy] = useState(false)
  useEffect(() => { onBusyChange(mainBusy || replyBusy) }, [onBusyChange, mainBusy, replyBusy])
  return <>
    <BotRequestForm referenceSelection={referenceSelection} active={active} agentPicker={agentPicker} embedded historyInList={!showHistory} onChangeSource={onChangeSource} initialPreferences={initialPreferences} onPreferencesChange={onPreferencesChange} onPreviewTitle={onPreviewTitle} owner={owner} sourceKind={sourceKind} sourceId={sourceId} instruction={instruction} initialOperationId={operationId}
      onInstructionChange={onInstructionChange} otherPending={replyBusy} onBusyChange={setMainBusy} onClose={onClose} onSaved={() => { setRevision(value => value + 1); onSaved() }} />
    {showHistory && <BotRequestHistory owner={owner} sourceId={sourceId} sourceKind={sourceKind} revision={revision} onBusyChange={setReplyBusy} blocked={mainBusy} />}
  </>
}

function BotRequestForm({ referenceSelection, active = true, agentPicker, historyInList = false, initialPreferences, onPreferencesChange, embedded = false, reissue, replyToRequestId, replyConnectionId, replyAttachment, otherPending = false, onPreviewTitle, onChangeSource, owner, sourceKind, sourceId, status, instruction, initialOperationId, onBusyChange, onInstructionChange, onClose, onSaved }: { referenceSelection: ReferenceSelection; active?: boolean; agentPicker?: BotAgentPickerControl; historyInList?: boolean; onChangeSource?: () => void; initialPreferences?: BotRequestPreferences; onPreferencesChange?: (value: BotRequestPreferences) => void; embedded?: boolean; reissue?: ConversationTurn; replyToRequestId?: string; replyConnectionId?: string; replyAttachment?: ConversationTurn["source_attachment"]; otherPending?: boolean; onPreviewTitle?: (kind: SourceKind, id: string, title: string) => void; owner: string; sourceKind: SourceKind; sourceId: string; status?: string; instruction: string; initialOperationId?: string; onBusyChange?: (busy: boolean) => void; onInstructionChange: (text: string) => void; onClose: () => void; onSaved: (limitedDay: string | null) => void }) {
  const sourceState = useContext(BotRequestSourceStateContext)
  const [previewRevision, setPreviewRevision] = useState(sourceState.revision)
  const sourceReady = !sourceState.blockedReason && previewRevision === sourceState.revision
  const titleId = useId()
  const opener = useRef<HTMLButtonElement>(null)
  const instructionRef = useRef<HTMLTextAreaElement>(null)
  const [instructionUndo, setInstructionUndo] = useState<string[]>([])
  const operationId = useRef(initialOperationId ?? crypto.randomUUID())
  const [preview, setPreview] = useState<Preview | null>(null)
  const [connectionId, setConnectionId] = useState("")
  const destinationLabel = reissue ? "今回の依頼先" : "担当エージェント"
  const statusReissue = reissue?.operation === "set_task_status"
  const [operation, setOperation] = useState<Operation>("create_document_draft")
  const [targetStatus, setTargetStatus] = useState<"pending" | "in_progress">(reissue?.target_status === "in_progress" ? "in_progress" : "pending")
  const [error, setError] = useState<RequestFailure | null>(null)
  const [pending, setPending] = useState(false)
  const [saved, setSaved] = useState<Saved | null>(null)
  const [requestMode, setRequestMode] = useState<BotRequestMode>(initialPreferences?.mode ?? "deadline")
  const [deadline, setDeadline] = useState(initialPreferences?.deadline ?? "")
  const prior = reissue && reissueDraft(reissue)
  const [note, setNote] = useState(prior?.note ?? initialPreferences?.note ?? "")
  const [deadlineError, setDeadlineError] = useState<string | null>(null)
  const { references } = referenceSelection
  const separateSettings = sourceKind === "task" || Boolean(instruction || note || references.length)
  useEffect(() => { onBusyChange?.(pending); return () => onBusyChange?.(false) }, [onBusyChange, pending])
  const statusAllowed = sourceKind === "task" && (status === "pending" || status === "in_progress")

  async function load() {
    setPending(true)
    setError(null)
    try {
      const next = await apiFetchForOwner<Preview>(`/api/v1/bot/requests/preview?source_kind=${sourceKind}&source_id=${encodeURIComponent(sourceId)}`, owner, { cache: "no-store" })
      setPreview(next)
      const selectedConnection = reissue ? "" : connectionFor(owner, next, replyToRequestId, replyConnectionId)
      const options = botRequestDeadlineOptions(next, selectedConnection)
      if (options?.enabled && options.recommended_due_at) setDeadline(current => current || localDeadlineValue(options.recommended_due_at!, true))
      setPreviewRevision(sourceState.revision)
      setError(null)
      onPreviewTitle?.(sourceKind, sourceId, next.title_preview)
      setConnectionId(selectedConnection)
    } catch (cause) {
      setError(requestFailure(cause))
    } finally {
      setPending(false)
    }
  }

  useEffect(() => {
    let active = true
    const previousFocus = document.activeElement
    void apiFetchForOwner<Preview>(`/api/v1/bot/requests/preview?source_kind=${sourceKind}&source_id=${encodeURIComponent(sourceId)}`, owner, { cache: "no-store" }).then(next => {
      if (!active) return
      setPreview(next)
      const selectedConnection = reissue ? "" : connectionFor(owner, next, replyToRequestId, replyConnectionId)
      const options = botRequestDeadlineOptions(next, selectedConnection)
      if (options?.enabled && options.recommended_due_at) setDeadline(current => current || localDeadlineValue(options.recommended_due_at!, true))
      setPreviewRevision(sourceState.revision)
      setError(null)
      onPreviewTitle?.(sourceKind, sourceId, next.title_preview)
      setConnectionId(selectedConnection)
      setPending(false)
      if (!reissue && document.activeElement === previousFocus) instructionRef.current?.focus()
    }).catch(cause => {
      if (!active) return
      setError(requestFailure(cause))
      setPending(false)
    })
    return () => { active = false }
  }, [owner, sourceId, sourceKind, onPreviewTitle, sourceState.revision, reissue, replyToRequestId, replyConnectionId])

  const assigneeMode = isBotRequestAssigneesEnabled() && Array.isArray(preview?.assignees)
  const assignee = preview?.assignees?.find(item => item.slot === "muse")
  const repairsAssignee = !reissue && assigneeMode && (!assignee?.connection_id || assignee.connection_stale)
  const choices = !preview ? [] : statusReissue ? preview.connections.filter(item => item.can_status) : draftConnections(preview)
  const connection = choices.find(item => item.id === connectionId)
  const choiceCode = (item: Preview["connections"][number]) => choices.filter(other => (other.client_name || "名称未設定") === (item.client_name || "名称未設定")).length > 1
    ? botConnectionDisplayCode(item.id, preview!.connections.map(other => other.id)) : null
  const choiceLabel = (item: Preview["connections"][number]) => {
    const name = item.client_name || "名称未設定", code = choiceCode(item)
    return code ? `${name}（照合コード ${code}）` : name
  }
  const selectedChoiceCode = connection ? choiceCode(connection) : null
  const operations: Operation[] = []
  // Only an existing status request can be reissued as a status change.
  if (statusReissue) {
    if (connection?.can_status && (preview?.status === "pending" || preview?.status === "in_progress")) operations.push("set_task_status")
  } else if (connection?.can_draft) operations.push("create_document_draft")
  const selected = operations.includes(operation) ? operation : operations[0]
  const needsBinding = !connection
  const taskBodyBytes = preview?.task_body_supported === true ? preview.task_body_attachment_bytes : undefined
  const [expandAttachment, setExpandAttachment] = useState(false)
  const priorAttachment = reissue?.source_attachment ?? replyAttachment
  const followUp = Boolean(replyToRequestId || reissue)
  const canExpand = followUp && priorAttachment !== "body" && (sourceKind === "document" || typeof taskBodyBytes === "number")
  const expand = canExpand && expandAttachment
  const includeSource = !followUp || priorAttachment === "body" || (sourceKind === "task" && priorAttachment === "title") || expand
  const includesTaskBody = sourceKind === "task" && typeof taskBodyBytes === "number" && (!followUp || priorAttachment === "body" || expand)
  const attachmentLabel = !includeSource ? "添付なし" : sourceKind === "task" && !includesTaskBody ? "タイトルのみ" : "タイトルと本文"
  const attachmentBytes = !includeSource ? 0 : includesTaskBody ? taskBodyBytes : preview?.attachment_bytes ?? 0
  const oversized = Boolean(preview && attachmentBytes > preview.attachment_limit)
  const conversations = preview?.request_options?.enabled === true
  const deadlineOptions = preview ? botRequestDeadlineOptions(preview, connectionId) : undefined
  const immediateAvailable = connection?.can_wake === true
  // 朝までに: both switches, the Worker's SQL readiness and the draft operation are required.
  const overnightQueue = preview?.overnight
  const overnightAvailable = conversations && isBotRequestOvernightEnabled() && overnightQueue?.enabled === true && selected === "create_document_draft"
  const mode: BotRequestMode = overnightAvailable && requestMode === "overnight" ? "overnight" : immediateAvailable && requestMode === "immediate" ? "immediate" : "deadline"
  const overnightLimit = overnightQueue?.limit ?? 10
  const overnightPending = connection ? overnightQueue?.queues.find(queue => queue.connection_id === connection.id)?.pending ?? 0 : 0
  const overnightFull = mode === "overnight" && overnightPending >= overnightLimit
  const noteLength = overnightNoteLength(note)
  const noteTooLong = mode === "overnight" && noteLength > OVERNIGHT_NOTE_MAX_CHARS
  const modeCount = 1 + (immediateAvailable ? 1 : 0) + (overnightAvailable ? 1 : 0)
  const prompt = mode === "overnight" ? note : instruction
  const { text: cleanedPrompt, needsEdit } = inspectReferenceLines(prompt)
  const unchanged = prior && (!cleanedPrompt.trim() || cleanedPrompt.trim() === (mode === "overnight" ? prior.note : prior.text).trim())
  const priorNeedsEdit = prior?.needsEdit && unchanged
  const redoNeedsEdit = (prior?.incomplete && unchanged) || (prior?.redo && !cleanedPrompt.trim())
  const instructionBlocked = needsEdit || priorNeedsEdit || redoNeedsEdit || (mode !== "overnight" && !cleanedPrompt.trim())
  const instructionTooLong = mode !== "overnight" && instruction.length > BOT_INSTRUCTION_LIMIT
  function changeInstruction(text: string) {
    if (pending || otherPending || text === instruction) return
    setInstructionUndo(current => [...current.slice(-19), instruction])
    onInstructionChange(text)
  }
  function chooseConnection(id: string) {
    if (pending || otherPending || replyToRequestId) return
    setConnectionId(id)
    if (!reissue) rememberBotChoice(owner, id, assignee?.connection_id ?? null)
    else if (preview && !deadline) {
      const recommended = botRequestDeadlineOptions(preview, id)?.recommended_due_at
      if (recommended) setDeadline(localDeadlineValue(recommended, true))
    }
  }
  const sourceStatus = sourceKind === "task" && preview?.status && Object.hasOwn(TASK_STATUS_LABELS, preview.status) ? TASK_STATUS_LABELS[preview.status as TaskStatus] : null
  const modeBlocked = conversations && (mode === "immediate" ? false : mode === "overnight" ? overnightFull || noteTooLong : !deadline)
  const conversationUnavailable = Boolean(replyToRequestId && !conversations)
  async function submit() {
    if (!sourceReady || !preview || !connection || !selected || pending || otherPending || needsBinding || oversized || modeBlocked || conversationUnavailable || instructionBlocked || instructionTooLong || (replyToRequestId && connection.id !== replyConnectionId)) return
    setPending(true)
    setError(null)
    try {
      let dueAt: string | undefined
      if (conversations && mode === "deadline") {
        try { dueAt = completionDeadline(deadline, deadlineOptions!.max_due_at, deadlineOptions!.min_due_at); setDeadlineError(null) }
        catch (cause) { setDeadlineError(cause instanceof Error ? cause.message : "完了希望日時を確認してください。"); return }
      }
      // Preserve an auto-filled recommendation too: an ambiguous POST must
      // replay with the same deadline and operation ID after closing the dock.
      onPreferencesChange?.({ mode, deadline, note })
      const overnight = mode === "overnight"
      let rememberedRoute = assignee?.connection_id ?? null
      // A per-request choice must not retarget the shared MCP destination. Repair missing/stale routes only.
      // A reply never changes the remembered choice or the shared route.
      if (!replyToRequestId && repairsAssignee) {
        try {
          await apiFetchForOwner("/api/v1/bot/requests/assignees", owner, { method: "PUT", body: JSON.stringify({ slot: "muse", connection_id: connection.id }) })
          rememberedRoute = connection.id
        } catch (cause) {
          if (!(cause instanceof ApiException) || !["assignee_pending", "assignee_conflict", "assignee_unconfigured"].includes(cause.error.code)) throw cause
          // A browser request stays explicitly connection-scoped when the shared MCP route cannot change.
        }
      }
      const submittedDay = tokyoDay()
      const result = await apiFetchForOwner<Saved>("/api/v1/bot/requests", owner, {
        method: "POST",
        body: JSON.stringify({
          client_operation_id: operationId.current,
          connection_id: connection.id,
          source_kind: sourceKind,
          source_id: sourceId,
          expected_source_version: preview.version,
          operation: selected,
          // Overnight uses the Worker's fixed production-pack template plus the optional note.
          ...(overnight ? (cleanedPrompt.trim() ? { overnight_note: cleanedPrompt.trim() } : {}) : { instruction: cleanedPrompt }),
          ...(references.length ? { reference_document_ids: references.map(item => item.id) } : {}),
          include_source_text: includeSource,
          ...(replyToRequestId && expand ? { expand_source_attachment: true } : {}),
          ...(includesTaskBody ? { include_task_body: true } : {}),
          ...(conversations ? { request_mode: mode, ...(dueAt ? { due_at: dueAt } : {}), ...(replyToRequestId ? { reply_to_request_id: replyToRequestId } : {}) } : {}),
          ...(selected === "set_task_status" && !overnight ? { target_status: targetStatus } : {}),
        }),
      })
      if (!replyToRequestId && !reissue) rememberBotChoice(owner, connection.id, rememberedRoute)
      const limitedDay = result.usage_limited ? result.usage_day ?? submittedDay : null
      setSaved({ ...result, usage_day: limitedDay ?? undefined })
      onSaved(limitedDay)
    } catch (cause) {
      const failure = requestFailure(cause)
      setError(failure)
      if (cause instanceof ApiException && cause.error.code === "version_conflict") {
        operationId.current = crypto.randomUUID()
        await load()
        setError({ message: "対象が更新されました。渡す内容を確認して、もう一度保存してください。" })
      }
      if (cause instanceof ApiException && cause.error.code === "overnight_queue_full") await load()
      if (cause instanceof ApiException && cause.error.code === "invalid_deadline") {
        await load()
        setDeadlineError(failure.message)
      }
    } finally {
      setPending(false)
    }
  }

  return (
    <section aria-labelledby={titleId} className={embedded ? "space-y-4" : "rounded-lg border border-border-default bg-card p-4"}>
      {embedded ? <h2 id={titleId} className="sr-only">依頼内容</h2> : <div className="flex items-start justify-between gap-3">
        <h2 id={titleId} className="text-base font-semibold text-text-primary">{reissue ? "依頼を出し直す" : "Botに頼む"}</h2>
        <button ref={opener} className="action-secondary" disabled={Boolean((replyToRequestId || reissue) && pending) || otherPending} onClick={onClose} type="button">閉じる</button>
      </div>}
      {!embedded && (!error || preview) && <p className="mt-3 text-sm leading-6 text-text-secondary">
        {preview && (includeSource
          ? `依頼文に対象の${attachmentLabel}を添付します。`
          : references.length ? "依頼文と選んだ参考資料のリンクを渡します。" : "依頼文のみを渡します。")}
        公開・承認はしません。
      </p>}
      {!preview && pending && <p role="status" className="text-sm leading-6 text-text-secondary">対象とBot接続を確認しています…</p>}
      {error && <div className="mt-3">
        <BotRequestNotice {...error} separate={separateSettings}
          retry={!preview ? load : undefined} busy={pending || otherPending} />
      </div>}
      {!preview && error ? (
        onChangeSource && <button type="button" className="action-secondary mt-3" onClick={onChangeSource}>対象を変更</button>
      ) : saved ? (
        <div className="mt-4 space-y-3">
          <p role="status" className="text-sm text-text-primary">依頼を保存しました。{historyInList ? "結果は「履歴一覧」で確認できます。" : "結果は下の依頼の履歴で確認できます。"}</p>
          {saved.usage_day && <DailyLimitNotice key={saved.usage_day} day={saved.usage_day} />}
          {conversations && <p className="text-sm leading-6 text-text-secondary">{wakeMessage(saved.wake)}</p>}
          {/* Restore this block to show wake details and retry controls. */}
          <DeferredBotRequestUi>
          <p role="status" className="text-sm leading-6 text-text-primary">依頼を保存しました。{assigneeMode ? (saved.wake === "unconfigured" ? assigneeDeliveryMessage({ bound: true, canWake: false }) : wakeMessage(saved.wake)) : wakeMessage(saved.wake)}</p>
          <div className="space-y-1 rounded-lg border border-border-default p-3">
            <p className="text-sm font-semibold text-text-primary">次にすること</p>
            <p className="text-sm leading-6 text-text-secondary">{saved.wake === "unconfigured" ? "接続先のBotアプリで依頼の確認を頼んでください。" : saved.wake === "stopped" ? "接続の許可を確認してください。接続し直しても、元の依頼の宛先は自動では変わりません。" : "この項目の依頼履歴から結果を確認できます。"} Botが取得済みかは、まだ確認できません。</p>
          </div>
          <p className="text-sm text-text-secondary">依頼済み・状態: {requestStateLabel(saved.request.state, saved.request.expires_at)}</p>
          {saved.request.result_href && <Link className="action-secondary w-full sm:w-auto" href={saved.request.result_href}>結果を開く</Link>}
          {canRetryWake(saved.wake) && (
            <button className="action-secondary w-full sm:w-auto" onClick={() => void retryWake(saved.request.id)} type="button">起動を再送する</button>
          )}
          </DeferredBotRequestUi>
        </div>
      ) : (
        <form className="mt-4 space-y-4" onSubmit={event => { event.preventDefault(); void submit() }}>
          <fieldset disabled={pending || otherPending} className="min-w-0 overflow-hidden rounded-xl border border-border-default bg-card p-4">
            <legend className="sr-only">依頼する対象と担当</legend>
            <div className="flex items-center justify-between gap-3 text-xs">
              <span className="rounded-md bg-brand/10 px-2 py-1 font-medium text-brand">{sourceKind === "task" ? "タスク" : "ドキュメント"}</span>
              {sourceStatus && <span className="flex items-center gap-2 text-text-secondary"><span aria-hidden className="h-1.5 w-1.5 rounded-full bg-brand" />{sourceStatus}</span>}
            </div>
            <div className="mt-3 flex min-w-0 items-start justify-between gap-2">
              <h3 className="min-w-0 break-words text-lg font-semibold leading-7 text-text-primary">{preview ? preview.title_preview || "無題" : "対象を確認しています…"}</h3>
              {onChangeSource && <button className="action-secondary shrink-0 action-compact" type="button" onClick={onChangeSource}>対象を変更</button>}
            </div>
            <div className="mt-3 flex min-w-0 items-center gap-3 border-t border-border-default pt-4">
              <span className="grid h-11 w-11 shrink-0 place-items-center rounded-lg border border-border-default bg-primary text-brand"><Bot aria-hidden className="h-5 w-5" /></span>
              <div className="min-w-0 flex-1">
                {preview && !choices.length ? (
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div role="status">
                      <p className="text-xs text-text-secondary">{destinationLabel}</p>
                      <p className="text-base font-semibold text-text-primary">未設定</p>
                      {preview.connections.length > 0 && <p className="text-xs text-text-secondary">{statusReissue ? "ステータスの変更権限が必要です。" : "下書きの作成権限が必要です。"}</p>}
                    </div>
                    <SettingsLink separate={separateSettings} />
                  </div>
                ) : replyToRequestId ? <div>
                  <p className="text-xs text-text-secondary">{destinationLabel}</p>
                  <p className="text-base font-semibold text-text-primary">{connection ? choiceLabel(connection) : !preview ? "接続を確認しています…" : "この接続は使えません"}</p>
                  {selectedChoiceCode && <p className="break-all text-xs leading-5 text-text-secondary">照合コード {selectedChoiceCode}</p>}
                </div> : <label className="block text-xs text-text-secondary">{destinationLabel}
                  <select name="task_bot" aria-label={destinationLabel} className="min-h-11 w-full min-w-0 rounded-lg bg-transparent text-base font-semibold text-text-primary outline-none focus-visible:ring-2 focus-visible:ring-brand/40 disabled:opacity-50 sm:text-sm" value={connectionId} disabled={pending || otherPending || !choices.length} onChange={event => chooseConnection(event.target.value)}>
                    <option value="" disabled>{preview ? "Botを選ぶ" : "接続を確認しています…"}</option>
                    {choices.map(item => <option key={item.id} value={item.id}>{choiceLabel(item)}</option>)}
                  </select>
                </label>}
                {!replyToRequestId && selectedChoiceCode && <p className="break-all text-xs leading-5 text-text-secondary">照合コード {selectedChoiceCode}</p>}
              </div>
            </div>
            {reissue && <p className="mt-3 text-sm leading-6 text-text-secondary">
              {preview && !choices.length ? "接続設定でBotを接続してください。" : "選んだ接続には今回の依頼だけを送ります。"}
              固定の担当は変わりません。元の依頼は取り消すか期限が切れるまで残ります。
            </p>}
            {statusReissue && <p className="mt-2 text-sm text-text-primary">ステータスを「{targetStatus === "pending" ? "未着手" : "進行中"}」に変更する依頼です。{connection && !selected && "現在のタスクの状態では依頼できません。"}</p>}
            {replyToRequestId && connection && <p role="note" className="mt-3 text-sm leading-6 text-text-secondary">続けて依頼する先は、この履歴のBotです。別のBotへ頼む場合は、「依頼する」から新しい依頼を保存してください。</p>}
            {replyToRequestId && preview && !connection && <p role="status" className="mt-3 text-sm leading-6 text-text-secondary">この依頼先の接続は使えません。別のBotへ頼む場合は、「依頼する」から新しい依頼を保存してください。</p>}
            {!replyToRequestId && connection && repairsAssignee && <p role="note" className="mt-3 text-sm leading-6 text-text-secondary">Botから届く依頼の受け取り先も、この接続に設定します。設定後は依頼を保存できなくても、受け取り先の設定は残ります。</p>}
          </fieldset>
          {agentPicker && !replyToRequestId && choices.length > 0 && <BotAgentMenu control={agentPicker} choices={choices.map(item => ({ id: item.id, label: choiceLabel(item) }))} selectedId={connectionId} disabled={pending || otherPending} onSelect={chooseConnection} />}
          <DeferredBotRequestUi>
          {operations.length > 1 ? <label className="block text-sm font-medium text-text-primary">
            頼むこと
            <RequestSelect value={selected ?? ""} onChange={event => setOperation(event.target.value as Operation)}>
              {operations.map(item => <option key={item} value={item}>{item === "create_document_draft" ? "新しい下書きを作る" : "作業を未着手・進行中の間で変える"}</option>)}
            </RequestSelect>
          </label> : <div className="space-y-2">
            <p className="text-sm font-medium text-text-primary">頼むこと</p>
            <p className="text-sm text-text-secondary">{selected === "create_document_draft" ? "新しい下書きを作る" : selected === "set_task_status" ? "作業を未着手・進行中の間で変える" : "選べる操作がありません"}</p>
          </div>}
          <p className="text-sm leading-6 text-text-secondary">{!connection ? "接続を確認すると、頼める操作を確認できます。" : operations.length === 0 ? "この接続では、この対象に頼める操作がありません。接続の許可と対象の状態を確認してください。" : operations.length === 1 ? "この接続で頼める操作は1つです。許可された操作と対象の状態に合わせて表示しています。" : "接続で許可された操作と、対象の状態に合わせて選べます。"}</p>
          {selected === "set_task_status" && statusAllowed && (
            <label className="block text-sm font-medium text-text-primary">
              変える状態
              <RequestSelect value={targetStatus} onChange={event => setTargetStatus(event.target.value as "pending" | "in_progress")}>
                <option value="pending">未着手</option>
                <option value="in_progress">進行中</option>
              </RequestSelect>
            </label>
          )}
          </DeferredBotRequestUi>
          {mode !== "overnight" && <BotInstructionEditor id={titleId} value={instruction} disabled={!active || pending || otherPending} inputRef={instructionRef} onChange={changeInstruction} canUndo={instructionUndo.length > 0} onUndo={() => { if (pending || otherPending) return; const previous = instructionUndo.at(-1); if (previous !== undefined) { setInstructionUndo(current => current.slice(0, -1)); onInstructionChange(previous) } }} />}
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="flex items-center gap-2 text-sm font-semibold text-text-primary"><Paperclip aria-hidden className="h-4 w-4 text-text-secondary" />参照するドキュメント・資料</h3>{preview && <span className="shrink-0 text-xs text-text-secondary">添付 {references.length + (includeSource ? 1 : 0)}件</span>}</div>
            <div className="rounded-xl border border-border-default bg-card p-4">
              <p className="mb-2 text-xs font-semibold text-text-secondary">依頼対象</p>
              <div className="flex min-w-0 items-center gap-3">
                <FileText aria-hidden className="h-5 w-5 shrink-0 text-brand" />
                <div className="min-w-0 flex-1">
                  <p className="break-words text-sm font-medium text-text-primary">{preview ? preview.title_preview || "無題" : "対象を確認しています…"}</p>
                  {preview && <p className="mt-1 text-xs text-text-secondary">
                    {attachmentLabel}
                    {includeSource && ` · ${(attachmentBytes / 1024).toFixed(1)} KB / 上限 ${((preview.attachment_limit ?? 16384) / 1024).toFixed(0)} KB`}
                  </p>}
                </div>
                {preview && includeSource && !oversized && <Check aria-hidden className="h-4 w-4 shrink-0 text-brand" />}
              </div>
              {canExpand && <label className="mt-2 flex min-h-11 items-center gap-2 text-sm text-text-primary">
                <input type="checkbox" disabled={pending || otherPending} checked={expand} onChange={event => setExpandAttachment(event.target.checked)}
                  aria-label={sourceKind === "task" ? "タスクのタイトルと本文を添付する" : "ドキュメントのタイトルと本文を添付する"} />
                {sourceKind === "task" ? "タスク" : "ドキュメント"}のタイトルと本文を添付する
              </label>}
              <p className="mt-3 text-xs leading-6 text-text-secondary">{!includeSource ? "依頼文に対象のタイトルと本文は添付しません。" : sourceKind === "document" ? "依頼文・タイトル・保存済み本文を渡します。未保存の編集内容は含みません。" : includesTaskBody ? "依頼文・タイトル・保存済みの目的・判断・問題・成果・説明を渡します。関連資料と未保存の編集内容は含みません。" : "依頼文・タイトルを渡します。タスクの説明文は含みません。"}</p>
              <p className="mt-1 text-xs leading-6 text-text-secondary">文脈パックを許可した接続は、同じスペースと添付資料の関連箇所も別途取得できます。保護中の資料は対象外です。</p>
              {oversized && <div role="alert" className="mt-3 space-y-2"><p className="text-sm leading-6 text-text-primary">対象の内容が上限を超えています。対象を短く保存してから、内容を再取得してください。長い本文を切り捨てて送ることはありません。</p><button className="action-secondary" disabled={pending || otherPending} onClick={() => void load()} type="button">対象の内容を再取得</button></div>}
            </div>
            {(needsEdit || priorNeedsEdit) ? <p role="alert" className="text-sm leading-6 text-status-failed">{REFERENCE_EDIT_MESSAGE}</p>
              : redoNeedsEdit ? <p role="alert" className="text-sm leading-6 text-status-failed">修正指示と参照条件を確認し、もう一度入力してください。</p>
              : (reissue || cleanedPrompt !== prompt) && <p role="status" className="text-sm leading-6 text-text-secondary">以前の参考資料の行は送信されません。必要な資料を選び直してください。</p>}
            <BotReferencePicker owner={owner} {...referenceSelection} disabled={!active || pending || otherPending} sourceDocumentId={sourceKind === "document" ? sourceId : undefined} />
          </div>
          {conversations && <fieldset className="space-y-3 rounded-lg border border-border-default p-3" disabled={pending || otherPending}>
            <legend className="px-1 text-sm font-semibold text-text-primary">依頼方法</legend>
            <div className={modeCount === 3 ? "grid gap-2 sm:grid-cols-3" : modeCount === 2 ? "grid gap-2 sm:grid-cols-2" : "grid gap-2"}>
              <label className={`flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border p-3 text-sm ${mode === "deadline" ? "border-brand bg-brand/10 text-brand" : "border-border-default text-text-secondary"}`}><input type="radio" name={`${titleId}-request-mode`} value="deadline" checked={mode === "deadline"} onChange={() => { setRequestMode("deadline"); onPreferencesChange?.({ mode: "deadline", deadline, note }); setDeadlineError(null) }} />期限を指定して依頼</label>
              {immediateAvailable && <label className={`flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border p-3 text-sm ${mode === "immediate" ? "border-brand bg-brand/10 text-brand" : "border-border-default text-text-secondary"}`}><input type="radio" name={`${titleId}-request-mode`} value="immediate" checked={mode === "immediate"} onChange={() => { setRequestMode("immediate"); onPreferencesChange?.({ mode: "immediate", deadline, note }); setDeadlineError(null) }} />今すぐ質問する</label>}
              {overnightAvailable && <label className={`flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border p-3 text-sm ${mode === "overnight" ? "border-brand bg-brand/10 text-brand" : "border-border-default text-text-secondary"}`}><input type="radio" name={`${titleId}-request-mode`} value="overnight" checked={mode === "overnight"} onChange={() => { setRequestMode("overnight"); onPreferencesChange?.({ mode: "overnight", deadline, note }); setDeadlineError(null) }} />朝までに</label>}
            </div>
            {mode === "overnight" ? <div className="min-w-0 space-y-3">
              <p className="text-sm leading-6 text-text-secondary">{OVERNIGHT_COPY}</p>
              <p className="text-xs leading-5 text-text-muted">ネタ案・台本・キャプション案・撮影リストをまとめる決まった指示で依頼します。</p>
              <p role="status" className={`text-sm tabular-nums ${overnightFull ? "text-status-failed" : "text-text-primary"}`} aria-label="今夜の依頼件数">今夜 {overnightPending}/{overnightLimit}件{overnightFull ? "（上限です。朝の処理が終わってから追加してください）" : ""}</p>
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label htmlFor={`${titleId}-overnight-note`} className="text-sm font-medium text-text-primary">ひとこと（任意）</label>
                  <span id={`${titleId}-overnight-count`} className={`text-xs tabular-nums ${noteTooLong ? "text-status-failed" : "text-text-secondary"}`}>{noteLength} / {OVERNIGHT_NOTE_MAX_CHARS}文字</span>
                </div>
                <textarea id={`${titleId}-overnight-note`} aria-describedby={`${titleId}-overnight-count`} className={`${field} min-h-24 w-full min-w-0 max-w-full resize-y`} placeholder="例：明るめの口調で、30秒以内に" value={note} onChange={event => { setNote(event.target.value); onPreferencesChange?.({ mode: "overnight", deadline, note: event.target.value }) }} aria-invalid={noteTooLong} />
              </div>
            </div> : mode === "deadline" ? <div className="min-w-0 space-y-3">
              {deadlineOptions!.min_due_at && deadlineOptions!.recommended_due_at && <div className="space-y-1 text-sm leading-6 text-text-secondary" aria-label="完了希望日時の目安">
                <p>早くて <time dateTime={deadlineOptions!.min_due_at}>{formatBotDeadlineJst(deadlineOptions!.min_due_at!)}</time></p>
                <p>推奨は <time dateTime={deadlineOptions!.recommended_due_at}>{formatBotDeadlineJst(deadlineOptions!.recommended_due_at!)}</time></p>
                <p className="text-xs leading-5 text-text-muted">{immediateAvailable ? "保存後に通知を1回試みます。届く時刻や完了時刻は保証されません。" : "Botが取りに来る間隔をもとにした目安です。処理時間や遅延を含む完了時刻の保証ではありません。"}</p>
              </div>}
              <label className="block text-sm text-text-secondary">完了希望日時<input className={`${field} mt-2 min-w-0 max-w-full`} type="datetime-local" required onInvalid={() => setDeadlineError(deadline ? botDeadlineErrorMessage(deadlineOptions!.min_due_at) : "完了希望日時を入力してください。")} value={deadline} min={deadlineOptions!.min_due_at ? localDeadlineValue(deadlineOptions!.min_due_at!, true) : undefined} max={localDeadlineValue(deadlineOptions!.max_due_at)} onChange={event => { setDeadline(event.target.value); onPreferencesChange?.({ mode: "deadline", deadline: event.target.value }); setDeadlineError(null) }} aria-invalid={Boolean(deadlineError)} aria-describedby={deadlineError ? `${titleId}-deadline-error` : undefined} /><span className="mt-2 block text-xs leading-5 text-text-muted">保存後に依頼し、指定した日時までの完了を希望します。指定できるのは7日以内です。</span></label></div> : <p className="text-sm leading-6 text-text-secondary">保存後にBotへの通知を1回試み、返信をこの依頼の履歴で待ちます。</p>}
            {deadlineError && <p id={`${titleId}-deadline-error`} role="alert" className="text-sm text-status-failed">{deadlineError}</p>}
          </fieldset>}
          {sourceState.description && <p className="text-sm leading-6 text-text-secondary">{sourceState.description}</p>}
          {previewRevision !== sourceState.revision && <p role="status" className="text-sm leading-6 text-text-secondary">保存済みの内容を再確認しています…</p>}
          {sourceState.blockedReason && <p role="status" className="text-sm leading-6 text-text-secondary">{sourceState.blockedReason}</p>}
          {conversationUnavailable && <p role="alert" className="text-sm text-status-failed">往復の依頼は現在利用できません。履歴を再取得してください。</p>}
          <button aria-busy={pending} className="action-primary w-full" disabled={!sourceReady || pending || otherPending || !preview || !selected || instructionBlocked || instructionTooLong || needsBinding || oversized || modeBlocked || conversationUnavailable || (Boolean(replyToRequestId) && connection?.id !== replyConnectionId)} type="submit">
            <ActionLabel busy={pending} pendingText={preview ? "保存中…" : "確認中…"} icon={<Bot aria-hidden className="h-5 w-5" />}>この内容でBotに依頼する</ActionLabel>
          </button>
          <p className="text-center text-xs leading-5 text-text-secondary">{statusReissue ? "タスクのステータスを変更する依頼です。" : "新しい下書きを作る依頼です。結果は人が確認します。"}</p>
          <button className="action-secondary w-full" disabled={pending || otherPending} onClick={onClose} type="button">キャンセル</button>
        </form>
      )}
    </section>
  )

  async function retryWake(id: string) {
    setPending(true)
    setError(null)
    try {
      const result = await apiFetchForOwner<{ wake: WakeCode }>(`/api/v1/bot/requests/${id}/wake`, owner, { method: "POST", body: "{}", cache: "no-store" })
      setSaved(current => current ? { ...current, wake: result.wake } : current)
    } catch (cause) {
      setError(requestFailure(cause))
    } finally {
      setPending(false)
    }
  }
}

function DailyLimitNotice({ day }: { day: string }) {
  const [expired, setExpired] = useState(false)
  // Recheck on any history refresh even when a background tab suspended its timers.
  const visible = !expired && day === tokyoDay()
  useEffect(() => {
    if (!visible) return
    const expire = () => { if (day !== tokyoDay()) setExpired(true) }
    const timer = setTimeout(expire, Math.max(0, Date.parse(day + "T15:00:00Z") - Date.now()))
    window.addEventListener("pageshow", expire)
    window.addEventListener("focus", expire)
    document.addEventListener("visibilitychange", expire)
    return () => {
      clearTimeout(timer)
      window.removeEventListener("pageshow", expire)
      window.removeEventListener("focus", expire)
      document.removeEventListener("visibilitychange", expire)
    }
  }, [day, visible])
  return visible ? <p role="status" className="text-sm leading-6 text-text-secondary">{usageNotice}</p> : null
}

// A saved reply closes its form immediately. The owner of the history
// retains only the notice while fresh rows replace the previous conversation.
export function useHistoryLimit(owner: string) {
  const [limit, setLimit] = useState<{ owner: string; day: string } | null>(null)
  if (limit && limit.owner !== owner) setLimit(null)
  return {
    saved: (day: string | null) => setLimit(day ? { owner, day } : null),
    notice: limit?.owner === owner && <DailyLimitNotice key={limit.day} day={limit.day} />,
  }
}

export function BotRequestHistory({ owner, sourceKind, sourceId, revision, onBusyChange, blocked = false, showGuide = true, active = true }: { active?: boolean; showGuide?: boolean; owner: string; sourceKind: SourceKind; sourceId: string; revision: number; onBusyChange?: (busy: boolean) => void; blocked?: boolean }) {
  const limit = useHistoryLimit(owner)
  const [history, setHistory] = useState<(HistoryPage & { version: number }) | null>(null)
  const items = history?.requests ?? null
  const truncated = history?.truncated ?? false
  const [open, setOpen] = useState(false)
  const [reissuing, setReissuing] = useState<string | null>(null)
  const [reissued, setReissued] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [seenRevision, setSeenRevision] = useState(revision)
  const [refreshRevision, setRefreshRevision] = useState(0)
  const [wasActive, setWasActive] = useState(active)
  const [settledVersion, setSettledVersion] = useState<number | null>(null)
  const [error, setError] = useState<RequestFailure | null>(null)
  const [pending, setPending] = useState<string | null>(null)
  const generation = useRef(0)
  // Invalidate links before the first visible render. A pending cancellation must
  // finish before another read can supersede its response.
  const entering = active && !wasActive
  const version = seenRevision + refreshRevision
  const refreshing = entering || revision !== seenRevision || settledVersion !== version
  const resultsCurrent = !refreshing && history?.version === version
  if (active !== wasActive && (!active || !pending)) {
    setWasActive(active)
    if (active) setRefreshRevision(value => value + 1)
  }
  if (revision !== seenRevision && !pending) {
    setSeenRevision(revision)
    if (revision > 0) setOpen(true)
  }
  useEffect(() => {
    const request = ++generation.current
    if (!isBotRequestsUiEnabled()) return
    const query = new URLSearchParams({ source_kind: sourceKind, source_id: sourceId })
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 15_000)
    void apiFetchForOwner<HistoryPage>(`/api/v1/bot/requests?${query}`, owner, { cache: "no-store", signal: controller.signal })
      .then(page => {
        if (generation.current !== request) return
        setHistory({ ...page, version })
        setError(null)
      })
      .catch(cause => {
        if (generation.current === request) setError(botHistoryFailure(cause))
      })
      .finally(() => {
        clearTimeout(timeout)
        if (generation.current === request) setSettledVersion(version)
      })
    return () => { generation.current += 1; clearTimeout(timeout); controller.abort() }
  }, [owner, sourceKind, sourceId, version])
  const changeSaving = useCallback((value: boolean) => {
    setSaving(value)
    onBusyChange?.(value)
  }, [onBusyChange])
  if (!isBotRequestsUiEnabled()) return null
  const refresh = () => setRefreshRevision(value => value + 1)
  const threaded = items?.some(item => item.conversation_id)
  const notice = refreshing ? <p role="status" className="text-sm text-text-secondary">履歴を確認しています…</p>
    : error && <BotRequestNotice {...error} hasHistory={Boolean(items?.length)} busy={blocked || Boolean(pending) || saving} retry={!threaded && !open ? refresh : undefined} />
  const latestDraft = resultsCurrent && history?.latest_draft_href
  const draftLink = sourceKind === "task" && typeof latestDraft === "string" && /^\/documents\/[1-9]\d*$/.test(latestDraft) && (
    <Link className="action-secondary" href={latestDraft}>最新の下書きを開く</Link>
  )
  if (threaded && items) return <>{limit.notice}{draftLink}<BotConversationHistory showGuide={showGuide} owner={owner} rows={items} truncated={truncated} error={notice} revision={version} resultsCurrent={resultsCurrent} blocked={blocked || refreshing} onBusyChange={onBusyChange} onRefresh={refresh} renderReply={(turn, done, busy, close) => <ConversationReply key={turn.id} owner={owner} sourceKind={sourceKind} sourceId={sourceId} turn={turn} onClose={close} onSaved={limited => { limit.saved(limited); done() }} onBusyChange={busy} />} /></>
  const pendingItems = items?.filter(item => requestIsOpen(item.state, item.expires_at)) ?? []
  const reachable = pendingItems.filter(item => !item.reference_needs_edit && !requestDisconnected(item))
  const locked = blocked || saving || Boolean(pending) || refreshing
  const summary = !items ? null : items.length === 0 ? "この項目への依頼はまだありません" : pendingItems.some(item => item.reference_needs_edit) ? "参照条件の修正が必要な依頼があります。" : pendingItems.some(requestDisconnected) ? "接続切れの依頼があります。履歴から出し直してください。" : reachable.length ? "未処理の依頼があります" : `最新の依頼: ${historyStateLabel(items[0])}`
  return (
    <section aria-busy={refreshing} className="space-y-3">
      {limit.notice}
      {notice}
      {draftLink}
      {summary && (!error || items?.length) ? <p className="text-sm leading-6 text-text-secondary">{summary}</p> : null}
      {showGuide && reachable.length > 0 && <BotRequestPendingGuide notificationAccepted={reachable.every(item => item.wake_state === "accepted")} />}
      {items && items.length > 0 && (
        <button disabled={saving} aria-expanded={open} className={open ? "action-secondary border-brand bg-hover" : "action-secondary"} onClick={() => setOpen(current => !current)} type="button">
          {open ? "履歴を閉じる" : "依頼の履歴"}
        </button>
      )}
      {open && (
        <>
        <button aria-busy={refreshing} className="action-secondary" disabled={locked} onClick={refresh} type="button"><ActionLabel busy={refreshing} pendingText="確認中…">状態を再確認</ActionLabel></button>
        <ul className="space-y-3">
          {items?.map(item => {
            const disconnected = requestDisconnected(item)
            const held = item.reference_needs_edit && requestIsOpen(item.state, item.expires_at)
            const wake = disconnected || held ? null : knownWake(item.wake_state)
            return (
              <li key={item.id} className="rounded-lg border border-border-default p-3">
                <p className="text-sm font-medium text-text-primary">{historyStateLabel(item)}</p>
                {item.created_by_bot === true && <p className="mt-1 text-sm text-text-secondary">Botが作成</p>}
                {/* Unwrap to restore historical wake messages. */}
                <DeferredBotRequestUi>{wake && <p className="mt-1 text-sm leading-6 text-text-secondary">{wakeMessage(wake)}</p>}</DeferredBotRequestUi>
                {item.instruction && <p className="mt-1 line-clamp-3 text-sm leading-6 text-text-secondary">{item.instruction}</p>}
                {held && !disconnected && <p className="mt-2 text-sm leading-6 text-text-primary">{REFERENCE_HOLD_GUIDE}</p>}
                {disconnected && reissued !== item.id && <p className="mt-2 text-sm leading-6 text-text-secondary">{DISCONNECTED_GUIDE}</p>}
                {disconnected && reissued === item.id && <p role="status" className="mt-2 text-sm text-text-primary">{REISSUED_NOTICE}</p>}
                <div className="mt-3 flex flex-wrap gap-2">
                  {disconnected && reissuing !== item.id && reissued !== item.id && <button className="action-secondary" disabled={locked} type="button" onClick={() => setReissuing(item.id)}>出し直す</button>}
                  {resultsCurrent && item.result_available !== false && item.result_href && <DraftCheckBadge check={item.draft_check} />}
                  {resultsCurrent && item.result_available !== false && item.result_href && <Link className="action-secondary" href={item.result_href}>結果を開く</Link>}
                  {resultsCurrent && item.state === "completed" && item.result_available === false && <p className="text-sm text-text-secondary">返信先のドキュメントは削除されたか、表示できません。</p>}
                  {requestIsOpen(item.state, item.expires_at) && (
                    <button aria-busy={pending === item.id} className="action-danger" disabled={locked} onClick={() => void cancel(item.id)} type="button">
                      <ActionLabel busy={pending === item.id} pendingText="取消中…">取り消す</ActionLabel>
                    </button>
                  )}
                  {/* Unwrap to restore manual wake retry; API/handler remains. */}
                  <DeferredBotRequestUi>{requestIsOpen(item.state, item.expires_at) && wake && canRetryWake(wake) && (
                    <button className="action-secondary" disabled={locked} onClick={() => void retry(item.id)} type="button">起動を再送する</button>
                  )}</DeferredBotRequestUi>
                </div>
                {disconnected && reissuing === item.id && <ConversationReply owner={owner} sourceKind={sourceKind} sourceId={sourceId}
                  turn={item} onClose={() => setReissuing(null)} onBusyChange={changeSaving}
                  onSaved={limited => { limit.saved(limited); setReissuing(null); setReissued(item.id); refresh() }} />}
              </li>
            )
          })}
          {truncated && <li className="text-sm text-text-secondary">古い依頼は表示していません。</li>}
        </ul>
        </>
      )}
    </section>
  )

  function updateRequest(id: string, patch: Partial<HistoryItem>) {
    setHistory(current => current && {
      ...current, requests: current.requests.map(item => item.id === id ? { ...item, ...patch } : item),
    })
  }

  async function cancel(id: string) {
    if (pending || refreshing) return
    const request = generation.current
    setPending(id)
    setError(null)
    try {
      await apiFetchForOwner(`/api/v1/bot/requests/${id}/cancel`, owner, { method: "POST", body: "{}", cache: "no-store" })
      if (generation.current !== request) return
      updateRequest(id, { state: "cancelled" })
    } catch (cause) {
      if (generation.current === request) setError(requestFailure(cause))
    } finally {
      if (generation.current === request) setPending(null)
    }
  }

  async function retry(id: string) {
    if (pending || refreshing) return
    const request = generation.current
    setPending(id)
    setError(null)
    try {
      const result = await apiFetchForOwner<{ wake: WakeCode }>(`/api/v1/bot/requests/${id}/wake`, owner, { method: "POST", body: "{}", cache: "no-store" })
      if (generation.current !== request) return
      const wake = result.wake === "skipped" ? "accepted" : result.wake
      updateRequest(id, { wake_state: wake })
    } catch (cause) {
      if (generation.current === request) setError(requestFailure(cause))
    } finally {
      if (generation.current === request) setPending(null)
    }
  }
}

export function ConversationReply({ owner, sourceKind, sourceId, turn, onSaved, onBusyChange, onClose }: {
  owner: string; sourceKind: SourceKind; sourceId: string; turn: ConversationTurn
  onSaved: (limitedDay: string | null) => void; onBusyChange: (value: boolean) => void; onClose: () => void
}) {
  const reissue = turn.connection_disconnected === true && turn.state === "pending"
  const correction = draftCorrection(turn)
  const [instruction, setInstruction] = useState(() => reissue ? stripReferenceLines(turn.instruction ?? "") : correction)
  const [references, setReferences] = useState<InstructionReference[]>([])
  const [operationId] = useState(() => crypto.randomUUID())
  const [closed, setClosed] = useState(false)
  if (closed) return <p className="text-sm text-text-secondary">再依頼の入力を閉じました。履歴を閉じて開くと再入力できます。</p>
  const overnight = reissue && turn.request_mode === "overnight"
  const form = <BotRequestForm referenceSelection={{ references, onChange: setReferences }} owner={owner} sourceKind={sourceKind} sourceId={sourceId} instruction={instruction} initialOperationId={operationId}
      initialPreferences={overnight ? { mode: "overnight", deadline: "" } : correction ? { mode: "deadline", deadline: "", note: correction } : undefined}
      {...(reissue ? { reissue: turn } : { replyToRequestId: turn.id, replyConnectionId: turn.connection_id, replyAttachment: turn.source_attachment })}
      onInstructionChange={setInstruction} onBusyChange={onBusyChange} onClose={reissue ? onClose : () => setClosed(true)} onSaved={onSaved} />
  if (reissue) return form
  return <div className="rounded-lg border border-border-default bg-card p-3"><h4 className="mb-3 text-sm font-semibold text-text-primary">{correction ? "やり直しを依頼" : "続けて依頼する"}</h4>{correction && <p className="mb-2 text-sm leading-6 text-text-secondary">注意点と前回の依頼文を編集できます。添付資料は必要に応じて選び直してください。</p>}{form}</div>
}
