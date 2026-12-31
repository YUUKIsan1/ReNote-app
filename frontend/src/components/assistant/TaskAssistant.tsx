"use client"

import { usageDeferredNotice, type UsageStatus } from "../../../../shared/ai-usage.ts"
import { DailyLimitNotice } from "@/components/common/DailyLimitNotice"

import { useLayoutEffect, useRef, useState } from "react"
import { createTask } from "@/lib/api/tasks"
import { QueuedOfflineError } from "@/lib/pwa/outbox"
import { parseTaskLine, tokyoDay, type LineFields, type LineProject, type OptionalFields } from "../../../../shared/task-line"
import { AssistantBoundary, AssistantResult, type Preference, type Session } from "./AppAI"

const field =
  "min-h-11 min-w-0 max-w-full rounded-xl border border-border-default bg-card px-3 text-sm text-text-primary focus-visible:outline-brand"

export function TaskAssistant({ projectId }: { projectId?: string }) {
  return (
    <AssistantBoundary>
      {(session) => <Tools key={projectId} session={session} projectId={projectId} />}
    </AssistantBoundary>
  )
}

// An empty ID explicitly means no project. A missing choice must never turn
// into that destination simply because the browser selects the first option.
function validProject(id: string | null, rows: LineProject[] | null | undefined): id is string {
  return !!rows && (id === "" || rows.some((p) => p.id === id))
}

function ProjectOptions({ projects, label }: { projects: LineProject[] | null | undefined; label: string }) {
  return (
    <>
      <option value="choose" disabled hidden>
        {projects ? "選び直してください" : "未確認"}
      </option>
      <option value="">{label}</option>
      {projects?.map((p) => (
        <option key={p.id} value={p.id}>
          {p.name}
        </option>
      ))}
    </>
  )
}

function Tools({ session, projectId }: { session: Session; projectId?: string }) {
  const [open, setOpen] = useState(false)
  const [list, setList] = useState<{ request: Session["request"]; rows: LineProject[] | null }>()
  const [retry, setRetry] = useState(0)
  const [selected, setSelected] = useState<string | null>("")
  const { request, preference, online } = session
  const suggest = !!preference?.available && preference.enabled
  const projects = online && list?.request === request ? list.rows : undefined
  useLayoutEffect(() => {
    if (!online || projectId || (!open && !suggest)) return
    let active = true
    void request<LineProject[]>({ action: "projects" })
      .then((rows) => {
        if (!active) return
        setList({ request, rows })
        setSelected((id) => (validProject(id, rows) ? id : null))
      })
      .catch(() => {
        if (!active) return
        setList({ request, rows: null })
        setSelected(null)
      })
    return () => {
      active = false
    }
  }, [online, open, projectId, request, suggest, retry])
  if (projectId && !suggest) return null
  const target = projectId ?? (validProject(selected, projects) ? selected : null)
  return (
    <section aria-label="タスクの入力と提案" className="my-3 min-w-0 text-sm">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        {!projectId && (
          <button
            type="button"
            aria-expanded={open}
            className="action-secondary min-h-11"
            onClick={() => {
              setList(undefined)
              setOpen(!open)
            }}
          >
            {open ? "入力を閉じる" : "一行で追加"}
          </button>
        )}
        {suggest && !projectId && (
          <label className="grid w-full min-w-0 gap-1 text-xs text-text-secondary sm:w-auto sm:max-w-xs">
            提案の対象
            <select
              aria-label="提案の対象"
              className={field + " w-full"}
              disabled={!projects}
              value={target ?? "choose"}
              onChange={(e) => setSelected(e.target.value)}
            >
              <ProjectOptions projects={projects} label="プロジェクトなし" />
            </select>
          </label>
        )}
        {suggest && target !== null && (
          <AssistantResult key={target} session={session} target={{ action: "suggest", projectId: target || null }} />
        )}
      </div>
      {!projectId &&
        online &&
        (open || suggest) &&
        !projects &&
        (projects === null ? (
          <p role="alert">
            プロジェクトを取得できません。
            <button
              type="button"
              className="action-secondary min-h-11"
              onClick={() => {
                setList(undefined)
                setRetry((n) => n + 1)
              }}
            >
              再読み込み
            </button>
          </p>
        ) : (
          <p role="status">プロジェクトを確認中…</p>
        ))}
      {open && <Entry session={session} projects={projects} />}
    </section>
  )
}

type Draft = Omit<LineFields, "projectId"> & { projectId: string | null }
type Hints = { values: OptionalFields; request: Session["request"] }
const expired = "AIの候補を取り消しました。入力内容を確認してください。"

async function consentCurrent(session: Session) {
  const { preference, request } = session
  if (!preference?.enabled || !preference.available || !preference.version) return false
  const current = await request<Preference>({ action: "settings" }).catch(() => null)
  return current?.enabled && current.available && current.version === preference.version
}

function Entry({ session, projects }: { session: Session; projects: LineProject[] | null | undefined }) {
  const [line, setLine] = useState("")
  const [draft, setDraft] = useState<Draft>()
  const [hints, setHints] = useState<Hints>()
  const [unresolved, setUnresolved] = useState<(keyof OptionalFields)[]>([])
  const [message, setMessage] = useState<string | { day: string }>("")
  const [busy, setBusy] = useState(false)
  const { preference, request } = session

  // Reconcile while rendering so a removed project cannot come back as a
  // previously confirmed choice, even if a later refresh returns it again.
  if (draft?.projectId && projects !== undefined && !validProject(draft.projectId, projects)) {
    setDraft({ ...draft, projectId: null })
  }
  if (
    hints &&
    (hints.request !== request ||
      !projects ||
      (hints.values.projectId && !validProject(hints.values.projectId, projects)))
  ) {
    setHints(undefined)
    setMessage(expired)
  }
  const fields = draft && { ...draft, ...hints?.values }
  const ready = fields && validProject(fields.projectId, projects)

  // A confirmation may finish after the editor closes or the hints expire.
  const activeHints = useRef<Hints | undefined>(undefined)
  useLayoutEffect(() => {
    if (!hints) return
    activeHints.current = hints
    let timer: ReturnType<typeof setTimeout>
    function expire() {
      activeHints.current = undefined
      setHints(undefined)
      setMessage(expired)
    }
    async function refresh() {
      const valid = await consentCurrent(session)
      if (activeHints.current !== hints) return
      if (valid) timer = setTimeout(refresh, 12000)
      else expire()
    }
    timer = setTimeout(refresh, 12000)
    const expiry = setTimeout(expire, 60000)
    return () => {
      activeHints.current = undefined
      clearTimeout(timer)
      clearTimeout(expiry)
    }
  }, [hints, session])

  function review() {
    if (!projects) return
    const { unresolved: missing, ...values } = parseTaskLine(line, projects)
    setDraft({ ...values, projectId: missing.includes("projectId") ? null : values.projectId })
    setUnresolved(missing)
    setMessage(missing.length ? "読み取れない項目があります。入力内容を確認してください。" : "")
  }
  function edit<K extends keyof LineFields>(key: K, value: LineFields[K]) {
    if (!draft) return
    setDraft({ ...draft, [key]: value })
    if (hints && key !== "title" && key in hints.values) {
      const values = Object.fromEntries(Object.entries(hints.values).filter(([name]) => name !== key))
      setHints(Object.keys(values).length ? { ...hints, values } : undefined)
      setMessage("")
    }
    setUnresolved((current) => current.filter((k) => k !== key))
  }
  async function complete() {
    if (!draft || busy || !projects) return
    setBusy(true)
    setHints(undefined)
    try {
      const submittedDay = tokyoDay()
      const result = await request<OptionalFields & UsageStatus>({
        action: "parse",
        line,
        version: preference?.version,
      })
      if (result.usage_limited) return setMessage({ day: result.usage_day ?? submittedDay })
      if (result.usage_deferred) return setMessage(usageDeferredNotice)
      const changes = Object.fromEntries(
        Object.entries(result).filter(
          ([k, value]) =>
            unresolved.includes(k as keyof OptionalFields) &&
            (k !== "projectId" || projects.some((p) => p.id === value)),
        ),
      )
      if (!Object.keys(changes).length) return setMessage("候補がありません。手動で設定してください。")
      if (!(await consentCurrent(session))) return setMessage(expired)
      setHints({ values: changes, request })
      setMessage("AIの候補を反映しました。保存前に確認してください。")
    } catch {
      setMessage("候補を取得できません。手動で設定してください。")
    } finally {
      setBusy(false)
    }
  }
  async function save() {
    if (!fields?.title.trim() || busy || !session.online || !ready) return
    setBusy(true)
    try {
      if (hints) {
        const valid = await consentCurrent(session)
        if (activeHints.current !== hints) return
        if (!valid) {
          setHints(undefined)
          setMessage(expired)
          return
        }
      }
      await createTask(
        {
          title: fields.title.trim(),
          project_id: fields.projectId || undefined,
          scheduled_at: fields.date ? fields.date + "T23:59:00+09:00" : undefined,
          labels: fields.priority ? ["優先度：" + fields.priority] : [],
          delegation_type: "other",
          time_budget_minutes: 30,
          source_memo_text: "",
        },
        session.owner,
      )
      setMessage("タスクを追加しました。")
    } catch (error) {
      if (!(error instanceof QueuedOfflineError)) {
        setMessage("追加を確認できません。タスク一覧と通信状態を確認してください。")
        return
      }
      setMessage("タスクを送信待ちにしました。接続が戻ると自動で送信します。")
    } finally {
      setBusy(false)
    }
    setLine("")
    setDraft(undefined)
    setHints(undefined)
  }
  return (
    <fieldset
      disabled={busy}
      className="mt-2 min-w-0 space-y-3 rounded-xl border border-border-default bg-secondary p-3"
    >
      <label className="block space-y-1">
        <span className="font-medium">一行でタスクを入力</span>
        <input
          aria-label="タスクを一行で入力"
          className={field + " w-full"}
          maxLength={240}
          autoComplete="off"
          value={line}
          placeholder="金曜までに LP 直す #ReNote !高"
          onChange={(e) => {
            setLine(e.target.value)
            setDraft(undefined)
            setHints(undefined)
            setMessage("")
          }}
        />
      </label>
      {!session.online && <p role="status">オフラインです。接続後に追加してください。</p>}
      {!fields ? (
        <button
          type="button"
          className="action-secondary min-h-11"
          onClick={review}
          disabled={!line.trim() || !projects}
        >
          内容を確認
        </button>
      ) : (
        <>
          <label className="block space-y-1">
            タイトル
            <input
              aria-label="タイトル"
              className={field + " w-full"}
              maxLength={240}
              value={fields.title}
              onChange={(e) => edit("title", e.target.value)}
            />
          </label>
          <div className="flex min-w-0 flex-wrap gap-2">
            <label className="grid min-w-0 max-w-full gap-1 text-xs text-text-secondary">
              期日（日本時間 23:59）
              <input
                className={field + " w-full rounded-full"}
                aria-label="期日"
                type="date"
                value={fields.date}
                onChange={(e) => edit("date", e.target.value)}
              />
            </label>
            <label className="grid min-w-0 max-w-full flex-1 gap-1 text-xs text-text-secondary">
              優先度
              <select
                className={field + " w-full rounded-full"}
                aria-label="優先度"
                value={fields.priority}
                onChange={(e) => edit("priority", e.target.value as LineFields["priority"])}
              >
                <option value="">なし</option>
                {["高", "中", "低"].map((p) => (
                  <option key={p}>{p}</option>
                ))}
              </select>
            </label>
            <label className="grid w-full min-w-0 gap-1 text-xs text-text-secondary">
              プロジェクト
              <select
                aria-label="プロジェクト"
                className={field + " w-full rounded-full"}
                disabled={!projects}
                value={ready ? (fields.projectId ?? "choose") : "choose"}
                onChange={(e) => edit("projectId", e.target.value)}
              >
                <ProjectOptions projects={projects} label="なし" />
              </select>
            </label>
          </div>
          {projects && !ready && <p role="status">保存先のプロジェクトを選び直してください。</p>}
          <p className="text-xs leading-5 text-text-secondary">優先度はラベルとして保存します。</p>
          <div className="flex flex-wrap gap-2">
            {preference?.enabled && preference.available && projects && unresolved.length > 0 && (
              <button type="button" className="action-secondary min-h-11" onClick={() => void complete()}>
                AIで候補を補う
              </button>
            )}
            <button
              className="action-primary min-h-11"
              type="button"
              disabled={!fields.title.trim() || !session.online || !ready}
              onClick={() => void save()}
            >
              タスクを追加
            </button>
          </div>
        </>
      )}
      {busy ? (
        <p role="status" className="text-text-secondary">処理中…</p>
      ) : typeof message === "object" ? (
        <DailyLimitNotice day={message.day} className="text-text-secondary" />
      ) : message && (
        <p role="status" className="text-text-secondary">{message}</p>
      )}
    </fieldset>
  )
}
