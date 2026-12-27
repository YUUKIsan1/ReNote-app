"use client"

import { LoadingRows } from "@/components/common/LoadingRows"
import { RetryLabel } from "@/components/common/ActionFeedback"
import Link from "next/link"
import { usePathname, useSearchParams } from "next/navigation"
import { useRef, useState } from "react"
import { WorkViewToggle } from "@/components/tasks/WorkViewToggle"
import type { WorkView } from "@/lib/tasks/work-view-menu"
import { projectPrimaryTabs, type ProjectPrimaryTab, type ProjectView } from "@/lib/projects/project-view"
import { createProjectInvite } from "@/lib/api/projects"
import { ProjectStatusOptionsProvider } from "@/components/projects/ProjectStatusOptionsContext"
import { ProjectCompletionControl } from "./ProjectCompletionControl"
import { ProjectManageMenu } from "@/components/projects/ProjectManageMenu"
import { ProjectDocumentCreate } from "./ProjectDocumentCreate"
import { CalendarDays } from "lucide-react"
import { ProjectQuickMemoScope } from "@/components/memos/QuickMemoProvider"
import { useOptionalProjectDetail } from "./ProjectDetailProvider"
import { formatOverviewDate, projectOverviewProgress, projectOverviewStatusLabel, isProjectOverviewComplete, summarizeProjectTaskCounts } from "@/lib/projects/overview-summary"
import { nearestProjectDeadline, projectDeadline } from "@/lib/projects/mobile-detail"
import type { ProjectStatusOption } from "@/types/task"

const EMPTY_STATUS_OPTIONS: ProjectStatusOption[] = []

function resolveActiveTab(
  pathname: string,
  searchParams: { get(name: string): string | null },
): ProjectPrimaryTab["id"] | null {
  if (pathname.includes("/documents") || ["documents", "outputs"].includes(searchParams.get("view") ?? "")) return "outputs"
  if (searchParams.get("view") === "overview") return "overview"
  return "work"
}
export function ProjectShell({ activeView, children, metadataLoading = false, onOutcomeSave, outcome, projectId, projectName, canManageInvite = false, statusOptions = EMPTY_STATUS_OPTIONS }: {
  activeView?: ProjectView; children: React.ReactNode; onOutcomeSave?: (outcome: string) => Promise<void>
  outcome: string; projectId: string; projectName: string; canManageInvite?: boolean; metadataLoading?: boolean; statusOptions?: ProjectStatusOption[]
}) {
  const detail = useOptionalProjectDetail()
  const documentCount = detail?.project?.document_count
  const documentBadge = !detail || detail.documents.error || documentCount === null ? "—"
    : documentCount ?? (detail.documents.loading ? (detail.collectionsEnabled ? "…" : "—") : detail.documents.items.length)
  const pathname = usePathname()
  const searchParams = useSearchParams()
  const activeTab = resolveActiveTab(pathname, searchParams)
  const primaryTabs = projectPrimaryTabs(projectId)
  const isCreatingTask = pathname.endsWith("/new")
  const workView: WorkView = activeView === "board" || searchParams.get("view") === "board" ? "board" : searchParams.get("view") === "story" ? "story" : "list"
  const [inviteMessage, setInviteMessage] = useState<string | null>(null)
  const [nameOverride, setNameOverride] = useState<{ projectId: string; value: string } | null>(null)
  const displayName = nameOverride?.projectId === projectId ? nameOverride.value : projectName
  function workViewHref(view: WorkView) {
    const params = new URLSearchParams(searchParams.toString())
    params.delete("view")
    if (view === "story") {
      params.delete("status")
      params.delete("delegation_type")
    }
    if (view !== "list") params.set("view", view)
    const query = params.toString()
    return query ? `/projects/${projectId}?${query}` : `/projects/${projectId}`
  }
  async function copyInviteLink() {
    try {
      const invite = await createProjectInvite(projectId)
      const url = `${window.location.origin}/project-invites/${invite.token}`
      await navigator.clipboard.writeText(url)
      setInviteMessage("招待リンクをコピーしました")
    } catch (error) {
      setInviteMessage(error instanceof Error ? error.message : "招待リンクを作成できませんでした")
    }
  }
  return (
    <ProjectStatusOptionsProvider initialOptions={statusOptions} key={projectId}>
    <div className={`mx-auto w-full max-w-[1120px] px-4 py-4 [overflow-wrap:anywhere] md:px-8 md:py-6 ${detail ? "pb-24 md:pb-24" : ""}`}>
      <Link href="/projects?view=list" className="inline-flex min-h-11 min-w-11 items-center justify-center text-sm font-medium text-text-secondary transition-colors hover:text-text-primary md:min-h-0 md:min-w-0">← プロジェクト一覧</Link>
      <header className="mt-3 border-b border-border-default pb-4">
        <div className="flex items-start justify-between gap-3">
          {metadataLoading ? (
            <div aria-label="プロジェクト情報を読み込み中" className="h-8 w-48 animate-pulse rounded-md bg-card" role="status" />
          ) : (
            <h1 className={`min-w-0 flex-1 break-words text-2xl font-semibold ${detail?.project && isProjectOverviewComplete(summarizeProjectTaskCounts(detail.project.task_counts_by_status), detail.project.completed_at) ? "text-text-secondary line-through" : "text-text-primary"}`}>{displayName}</h1>
          )}
          <div className="ml-auto shrink-0">
            <ProjectManageMenu
              canManageInvite={canManageInvite}
              displayName={displayName}
              onInvite={() => void copyInviteLink()}
              onNameChange={(value) => setNameOverride({ projectId, value })}
              projectId={projectId}
            />
          </div>
        </div>
        {detail ? <><ProjectHeaderSummary /><ProjectCompletionControl />{activeTab !== "overview" && <div className="hidden md:block"><OutcomeLine initialValue={detail.project?.outcome ?? outcome} onSave={value => detail.saveProject({ outcome: value })} projectId={projectId} /></div>}</> : metadataLoading ? (
          <div aria-hidden className="mt-2 h-5 w-72 max-w-full animate-pulse rounded-md bg-card" />
        ) : (
          <OutcomeLine initialValue={outcome} onSave={onOutcomeSave} projectId={projectId} />
        )}
        {inviteMessage && <p className="mt-2 text-xs text-text-secondary">{inviteMessage}</p>}
      </header>
      <div className="mt-4 flex flex-col gap-3 border-b border-border-default pb-3 md:flex-row md:items-center md:justify-between">
        <nav aria-label="プロジェクトビュー" className="grid grid-cols-[1fr_1fr_1.5fr] gap-1 md:flex">
          {primaryTabs.map((tab) => {
            const isActive = tab.id === activeTab
            return <Link aria-current={isActive ? "page" : undefined} className={`inline-flex min-h-11 min-w-0 items-center justify-center gap-1 rounded-lg px-2 text-sm font-medium transition-colors md:px-3 ${isActive ? "bg-sidebar-active text-text-primary" : "text-text-secondary hover:bg-hover hover:text-text-primary"}`} href={tab.href} key={tab.id}>{tab.label}{detail && tab.id === "work" ? <span className="whitespace-nowrap text-xs tabular-nums">({detail.project ? projectOverviewProgress(summarizeProjectTaskCounts(detail.project.task_counts_by_status)).total : "…"})</span> : detail && tab.id === "outputs" ? <span className="whitespace-nowrap text-xs tabular-nums">({documentBadge})</span> : null}</Link>
          })}
        </nav>
        {activeTab === "work" && !isCreatingTask ? (
          <div className="hidden md:block"><WorkViewToggle boardHref={workViewHref("board")} listHref={workViewHref("list")} storyHref={workViewHref("story")} view={workView} /></div>
        ) : activeTab === "outputs" ? (
          <ProjectDocumentCreate projectId={projectId} />
        ) : null}
      </div>
      {detail?.error && <div role="alert" className="mt-4 space-y-2 text-sm text-status-failed"><p>{detail.error}</p><button className="action-secondary" onClick={detail.retry}><RetryLabel /></button></div>}
      <div className="mt-4">{children}</div>
      {detail?.project && <ProjectQuickMemoScope projectId={detail.projectId} projectName={detail.project.name} ownerId={detail.owner} />}
    </div>
    </ProjectStatusOptionsProvider>
  )
}
export function OutcomeLine({ initialValue, onSave, projectId }: { initialValue: string; onSave?: (outcome: string) => Promise<void>; projectId: string }) {
  if (!onSave) return initialValue ? <p className="mt-2 text-sm text-text-secondary">{initialValue}</p> : <p className="mt-2 text-sm text-text-muted">このプロジェクトの成果を一文で書く</p>
  return <EditableOutcome initialValue={initialValue} key={`${projectId}:${initialValue}`} onSave={onSave} />
}

function EditableOutcome({ initialValue, onSave }: { initialValue: string; onSave: (outcome: string) => Promise<void> }) {
  const [editing, setEditing] = useState(false)
  const [value, setValue] = useState(initialValue)
  const [composing, setComposing] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const savedRef = useRef(initialValue)

  async function persist() {
    const next = value.trim()
    if (next === savedRef.current.trim()) {
      setEditing(false)
      return
    }
    try {
      await onSave(next)
    } catch {
      setSaveError("保存できませんでした。もう一度お試しください。")
      return
    }
    savedRef.current = next
    setValue(next)
    setSaveError(null)
    setEditing(false)
  }

  if (!editing) {
    return (
      <button
        className="mt-2 block min-h-11 w-full rounded-md px-1 py-0.5 text-left text-sm text-text-secondary transition-colors hover:bg-hover/60 hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
        onClick={() => {
          setSaveError(null)
          setEditing(true)
        }}
        type="button"
      >
        {value.trim() || <span className="text-text-muted">このプロジェクトの成果を一文で書く</span>}
      </button>
    )
  }

  return (
    <div className="mt-2">
      <label className="block">
        <span className="sr-only">プロジェクトの成果</span>
        <input
          autoFocus
          className="w-full rounded-md border border-border-default bg-primary px-2 py-1.5 min-h-11 text-base text-text-secondary md:text-sm outline-none placeholder:text-text-muted focus:border-brand/60 focus:text-text-primary"
          onBlur={() => {
            if (!composing) void persist()
          }}
          onChange={(event) => setValue(event.target.value)}
          onCompositionEnd={(event) => {
            setComposing(false)
            setValue(event.currentTarget.value)
          }}
          onCompositionStart={() => setComposing(true)}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              setValue(savedRef.current)
              setEditing(false)
              return
            }
            if (event.key === "Enter" && !composing) event.currentTarget.blur()
          }}
          placeholder="このプロジェクトの成果を一文で書く"
          type="text"
          value={value}
        />
      </label>
      {saveError && (
        <p className="mt-1 text-xs text-status-failed" role="alert">
          {saveError}
        </p>
      )}
    </div>
  )
}

function ProjectHeaderSummary() {
  const detail = useOptionalProjectDetail()
  if (!detail?.project) return <LoadingRows label="プロジェクト情報を読み込み中…" rows={1} className="mt-3" />
  const progress = summarizeProjectTaskCounts(detail.project.task_counts_by_status)
  const summary = projectOverviewProgress(progress)
  const nearest = detail.project.nearest_scheduled_at
  const deadline = nearest !== undefined
    ? projectDeadline(nearest)
    : detail.collectionsEnabled && !detail.tasks.loading && !detail.tasks.error ? nearestProjectDeadline(detail.tasks.items) : null
  return <div className="mt-3 space-y-3">
    <div className="flex flex-wrap items-center gap-2 text-xs">
      <span className="inline-flex items-center gap-1 rounded-md bg-brand-muted px-2 py-1 font-medium text-brand"><span aria-hidden>●</span>{projectOverviewStatusLabel(progress, detail.project.completed_at) ?? "状態未確認"}</span>
      {deadline && <p className="flex flex-wrap items-center gap-1 text-text-secondary"><CalendarDays aria-hidden className="h-4 w-4" /><span>期限</span><time dateTime={deadline.at}>{formatOverviewDate(deadline.at)}</time><span className="text-text-muted">・{deadline.label}</span></p>}
    </div>
    <div className="flex justify-between text-xs text-text-secondary"><p>{summary.completed} / {summary.total} 完了</p><p>{summary.percent}%</p></div>
    <div aria-label="タスクの進捗" aria-valuemin={0} aria-valuemax={100} aria-valuenow={summary.percent} role="progressbar" className="h-2 overflow-hidden rounded-full bg-hover"><div className="h-full rounded-full bg-brand" style={{ width: `${summary.percent}%` }} /></div>
  </div>
}
