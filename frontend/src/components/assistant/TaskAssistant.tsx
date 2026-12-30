"use client"

import { useEffect, useState } from "react"
import { createTask } from "@/lib/api/tasks"
import { parseTaskLine, type LineFields, type LineProject, type OptionalFields } from "../../../../shared/task-line"
import { AssistantBoundary, AssistantResult, type Session } from "./AppAI"

const field =
  "min-h-11 min-w-0 max-w-full rounded-xl border border-border-default bg-card px-3 text-sm text-text-primary focus-visible:outline-brand"

export function TaskAssistant({ projectId }: { projectId?: string }) {
  return (
    <AssistantBoundary>{(session) => <Tools key={projectId} session={session} projectId={projectId} />}</AssistantBoundary>
  )
}

function Tools({ session, projectId }: { session: Session; projectId?: string }) {
  const [open, setOpen] = useState(false)
  const [projects, setProjects] = useState<LineProject[] | null>()
  const [selected, setSelected] = useState(projectId ?? "")
  const { request, preference } = session
  const suggest = !!preference?.available && preference.enabled
  useEffect(() => {
    if (!open && (!suggest || projectId)) return
    let active = true
    void request<LineProject[]>({ action: "projects" })
      .then((rows) => {
        if (active) setProjects(rows)
      })
      .catch(() => {
        if (active) setProjects(null)
      })
    return () => {
      active = false
    }
  }, [open, projectId, request, suggest])
  if (projectId && !suggest) return null
  return (
    <section aria-label="タスクの入力と提案" className="my-3 min-w-0 text-sm">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        {!projectId && (
          <button type="button" aria-expanded={open} className="action-secondary min-h-11" onClick={() => setOpen(!open)}>
            {open ? "入力を閉じる" : "一行で追加"}
          </button>
        )}
        {suggest && !projectId && (
          <label className="grid w-full min-w-0 gap-1 text-xs text-text-secondary sm:w-auto sm:max-w-xs">
            提案の対象
            <select
              aria-label="提案の対象"
              className={field + " w-full"}
              value={selected}
              onChange={(e) => setSelected(e.target.value)}
            >
              <option value="">プロジェクトなし</option>
              {projects?.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
        )}
        {suggest && (
          <AssistantResult key={selected} session={session} target={{ action: "suggest", projectId: selected || null }} />
        )}
      </div>
      {open && <Entry session={session} projects={projects} />}
    </section>
  )
}

function Entry({ session, projects }: { session: Session; projects: LineProject[] | null | undefined }) {
  const [line, setLine] = useState("")
  const [fields, setFields] = useState<LineFields>()
  const [unresolved, setUnresolved] = useState<(keyof OptionalFields)[]>([])
  const [message, setMessage] = useState("")
  const [busy, setBusy] = useState(false)
  const { preference } = session
  function review() {
    const { unresolved: missing, ...values } = parseTaskLine(line, projects ?? [])
    setFields(values)
    setUnresolved(missing)
    setMessage(missing.length ? "読み取れない項目があります。入力内容を確認してください。" : "")
  }
  function edit<K extends keyof LineFields>(key: K, value: LineFields[K]) {
    if (!fields) return
    setFields({ ...fields, [key]: value })
    setUnresolved((current) => current.filter((k) => k !== key))
  }
  async function complete() {
    if (!fields || busy) return
    setBusy(true)
    try {
      const hints = await session.request<OptionalFields>({ action: "parse", line, version: preference?.version })
      const changes = Object.fromEntries(
        Object.entries(hints).filter(
          ([k, value]) =>
            unresolved.includes(k as keyof OptionalFields) && (k !== "projectId" || projects?.some((p) => p.id === value)),
        ),
      )
      setFields({ ...fields, ...changes })
      setMessage(
        Object.keys(changes).length
          ? "AIの候補を反映しました。保存前に確認してください。"
          : "候補がありません。手動で設定してください。",
      )
    } catch {
      setMessage("候補を取得できません。手動で設定してください。")
    } finally {
      setBusy(false)
    }
  }
  async function save() {
    if (!fields?.title.trim() || busy || !session.online) return
    setBusy(true)
    try {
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
      setLine("")
      setFields(undefined)
      setMessage("タスクを追加しました。")
    } catch {
      setMessage("追加を確認できません。タスク一覧と通信状態を確認してください。")
    } finally {
      setBusy(false)
    }
  }
  return (
    <fieldset disabled={busy} className="mt-2 min-w-0 space-y-3 rounded-xl border border-border-default bg-secondary p-3">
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
            setFields(undefined)
            setMessage("")
          }}
        />
      </label>
      {!session.online && <p role="status">オフラインです。接続後に追加してください。</p>}
      {projects === null && <p role="status">プロジェクトを取得できません。日付・優先度を確認できます。</p>}
      {!fields ? (
        <button
          type="button"
          className="action-secondary min-h-11"
          onClick={review}
          disabled={!line.trim() || projects === undefined}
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
                value={fields.projectId}
                onChange={(e) => edit("projectId", e.target.value)}
              >
                <option value="">なし</option>
                {projects?.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <p className="text-xs leading-5 text-text-secondary">優先度はラベルとして保存します。</p>
          <div className="flex flex-wrap gap-2">
            {preference?.enabled && preference.available && unresolved.length > 0 && (
              <button type="button" className="action-secondary min-h-11" onClick={() => void complete()}>
                AIで候補を補う
              </button>
            )}
            <button
              className="action-primary min-h-11"
              type="button"
              disabled={!fields.title.trim() || !session.online}
              onClick={() => void save()}
            >
              タスクを追加
            </button>
          </div>
        </>
      )}
      {(busy || message) && (
        <p role="status" className="text-text-secondary">
          {busy ? "処理中…" : message}
        </p>
      )}
    </fieldset>
  )
}
