"use client"

import Link from "next/link"
import { useEffect, useState } from "react"
import {
  AlarmClock,
  FileText,
  ListTodo,
  PlayCircle,
  RotateCcw,
  StickyNote,
} from "lucide-react"
import { fetchHomeResume, type ResumeItem, type ResumeTarget } from "@/lib/api/home-resume"
import { TASKS_CHANGED_EVENT } from "@/lib/api/tasks"
import { peekBrowserSessionUserId } from "@/lib/api/client"
import { dropInvalidVisitedRefs, visitedQueryParamsAsync } from "@/lib/last-visited"
import { trackProductEvent } from "@/lib/product-events"
import { projectViewPath } from "@/lib/projects/project-view"
import {
  RESUME_EMPTY_ACTION_HREF,
  RESUME_EMPTY_ACTION_LABEL,
  RESUME_EMPTY_MESSAGE,
  resumeViewState,
} from "@/lib/home/resume-state"
import { SectionHeading } from "@/components/dashboard/SectionHeading"

const VIEWED_SESSION_KEY = "renote.resume_card_viewed"

function readViewedSet(): Set<string> {
  try {
    const parsed: unknown = JSON.parse(window.sessionStorage.getItem(VIEWED_SESSION_KEY) ?? "[]")
    return new Set(Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : [])
  } catch {
    return new Set()
  }
}

function writeViewedSet(ids: Set<string>) {
  try {
    window.sessionStorage.setItem(VIEWED_SESSION_KEY, JSON.stringify([...ids]))
  } catch {
    // Storage unavailable — viewed events may repeat within the session.
  }
}

function resumeHref(item: ResumeItem): string {
  const resume = item.resume
  if (resume.task_id) return `/tasks/${resume.task_id}`
  if (resume.document_id) return `/documents/${resume.document_id}`
  if (resume.memo_id) return `/memos/${resume.memo_id}`
  return projectViewPath(item.project_id, "board")
}

function resumeLabel(resume: ResumeTarget): string {
  switch (resume.kind) {
    case "scheduled_task":
      return `期限を過ぎた作業：${resume.title ?? ""}`
    case "in_progress_task":
      return `途中の作業：${resume.title ?? ""}`
    case "last_opened":
      return `最後に開いた：${resume.title ?? ""}`
    case "suggested_memos":
      return `委託の下書きが ${resume.count ?? 0} 件あります`
    case "remaining":
      return `残り ${resume.count ?? 0} 件`
  }
}

function ResumeIcon({ resume }: { resume: ResumeTarget }) {
  const className = "mt-0.5 h-4 w-4 shrink-0 text-text-muted transition-colors group-hover:text-brand"
  if (resume.kind === "scheduled_task") return <AlarmClock className={className} />
  if (resume.kind === "in_progress_task") return <PlayCircle className={className} />
  if (resume.kind === "suggested_memos") return <StickyNote className={className} />
  if (resume.kind === "remaining") return <ListTodo className={className} />
  if (resume.document_id) return <FileText className={className} />
  if (resume.task_id) return <ListTodo className={className} />
  return <StickyNote className={className} />
}

export function ResumeCards() {
  const [items, setItems] = useState<ResumeItem[] | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)

  const [reloadTick, setReloadTick] = useState(0)

  useEffect(() => {
    let active = true

    visitedQueryParamsAsync()
      .then((visited) => fetchHomeResume(visited))
      .then((data) => {
        if (!active) return
        dropInvalidVisitedRefs(data.invalid_visited)
        setItems(data.items)
        setLoadError(null)
      })
      .catch((error: unknown) => {
        if (!active) return
        console.error("[resume] failed to load", error)
        setItems(null)
        setLoadError("読み込みに失敗しました")
      })
      .finally(() => {
        if (active) setLoading(false)
      })

    return () => {
      active = false
    }
  }, [reloadTick])

  function handleRetry() {
    setLoadError(null)
    setLoading(true)
    setReloadTick((tick) => tick + 1)
  }

  // Task mutations elsewhere on Home (e.g. 今日 section) change what the
  // server resolves — refetch so a completed task does not linger as a card.
  useEffect(() => {
    const onTasksChanged = () => setReloadTick((tick) => tick + 1)
    window.addEventListener(TASKS_CHANGED_EVENT, onTasksChanged)
    return () => window.removeEventListener(TASKS_CHANGED_EVENT, onTasksChanged)
  }, [])

  // resume_card_viewed fires once per card_id per account per session — mark
  // before emit so a re-run of this effect cannot send it twice.
  useEffect(() => {
    if (!items || items.length === 0) return
    const accountKey = peekBrowserSessionUserId() ?? "anonymous"
    const viewed = readViewedSet()
    const unseen = items.filter((item) => !viewed.has(`${accountKey}:${item.project_id}:${item.resume.kind}`))
    if (unseen.length === 0) return
    for (const item of unseen) viewed.add(`${accountKey}:${item.project_id}:${item.resume.kind}`)
    writeViewedSet(viewed)
    for (const item of unseen) {
      trackProductEvent("resume_card_viewed", {
        project_id: item.project_id,
        card_id: `${item.project_id}:${item.resume.kind}`,
      })
    }
  }, [items])

  const viewState = resumeViewState({ loading, loadError, itemCount: items ? items.length : null })

  if (viewState === "error") {
    return (
      <section aria-label="続きから始める" className="mb-6">
        <div className="app-surface flex items-center justify-between gap-3 rounded-2xl p-3 sm:p-4">
          <p className="text-sm text-text-muted">続きから始めるを読み込めませんでした</p>
          <button
            className="inline-flex items-center gap-1.5 rounded-md border border-border-default px-2.5 py-1.5 text-xs text-text-secondary transition-colors hover:bg-hover/60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand"
            onClick={handleRetry}
            type="button"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            再試行
          </button>
        </div>
      </section>
    )
  }

  if (viewState === "loading") {
    return (
      <section aria-label="続きから始める" aria-busy="true" className="mb-6">
        <div className="app-surface rounded-2xl p-2 sm:p-3">
          {[0, 1, 2].map((row) => (
            <div className="flex items-center gap-3 px-3 py-4" key={row}>
              <div className="h-4 w-4 animate-pulse rounded bg-hover/60" />
              <div className="h-4 flex-1 animate-pulse rounded bg-hover/60" />
            </div>
          ))}
        </div>
      </section>
    )
  }

  if (viewState === "empty" || !items) {
    return (
      <section aria-label="続きから始める" className="mb-6">
        <div className="mb-2 px-1">
          <SectionHeading eyebrow="RESUME" title="続きから始める" />
        </div>
        <div className="app-surface flex flex-col gap-3 rounded-2xl p-4 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-sm text-text-secondary">{RESUME_EMPTY_MESSAGE}</p>
          <Link
            className="inline-flex h-11 items-center justify-center rounded-lg bg-brand px-4 text-sm font-semibold text-brand-foreground transition-colors hover:bg-brand-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40 md:h-10"
            href={RESUME_EMPTY_ACTION_HREF}
          >
            {RESUME_EMPTY_ACTION_LABEL}
          </Link>
        </div>
      </section>
    )
  }

  return (
    <section aria-label="続きから始める" className="mb-6">
      <div className="mb-2 px-1">
        <SectionHeading eyebrow="RESUME" title="続きから始める" />
      </div>
      <div className="app-surface relative overflow-hidden rounded-2xl p-2 transition-colors duration-200 sm:p-3">
        <div className="pointer-events-none absolute inset-x-0 top-0 h-12 bg-gradient-to-b from-white/[0.02] to-transparent" />
        <div className="relative">
          {items.map((item) => {
            const cardId = `${item.project_id}:${item.resume.kind}`
            return (
              <Link
                className="group flex items-start gap-3 rounded-xl border-b border-border-default/40 px-3 py-4 transition-colors last:border-b-0 hover:bg-hover/60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand sm:gap-4"
                href={resumeHref(item)}
                key={cardId}
                onClick={() =>
                  trackProductEvent("resume_started", { project_id: item.project_id, card_id: cardId })
                }
              >
                <ResumeIcon resume={item.resume} />
                <div className="min-w-0 flex-1">
                  <div className="flex items-baseline justify-between gap-3">
                    <h3 className="truncate text-sm font-medium text-text-primary">
                      {resumeLabel(item.resume)}
                    </h3>
                  </div>
                  <p className="mt-1 truncate text-xs text-text-secondary">{item.project_name}</p>
                </div>
              </Link>
            )
          })}
        </div>
      </div>
    </section>
  )
}
