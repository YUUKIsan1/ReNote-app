"use client"

import Link from "next/link"
import { useEffect, useState } from "react"
import { useSearchParams } from "next/navigation"
import { Plus } from "lucide-react"
import { fetchGlobalWorkInbox } from "@/lib/api/work-inbox"
import { TaskInboxRow } from "@/components/projects/TaskInboxRow"
import { TaskCreatedNotice } from "@/components/tasks/TaskCreatedNotice"
import type { GlobalWorkInbox } from "@/types/project"

export function CrossInboxSection() {
  const searchParams = useSearchParams()
  const createdTaskId = searchParams.get("created")
  const [inbox, setInbox] = useState<GlobalWorkInbox | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let active = true

    fetchGlobalWorkInbox()
      .then((data) => {
        if (!active) return
        setInbox(data)
        setError(null)
      })
      .catch((fetchError: unknown) => {
        if (active) {
          setError(fetchError instanceof Error ? fetchError.message : "受信箱を読み込めませんでした")
        }
      })
      .finally(() => {
        if (active) setLoading(false)
      })

    return () => {
      active = false
    }
  }, [])

  if (loading) {
    return (
      <div className="space-y-3">
        {Array.from({ length: 3 }).map((_, index) => (
          <div
            className="h-[72px] animate-pulse rounded-lg border border-border-default bg-card"
            key={index}
          />
        ))}
      </div>
    )
  }

  if (error) {
    return (
      <div className="rounded-lg border border-border-default bg-card px-4 py-6 text-center">
        <p className="text-sm text-text-secondary">{error}</p>
        <button
          className="mt-4 text-sm font-semibold text-brand transition-colors hover:text-brand-hover"
          onClick={() => window.location.reload()}
          type="button"
        >
          再読み込み
        </button>
      </div>
    )
  }

  const tasks = inbox?.tasks ?? []

  if (tasks.length === 0) {
    return (
      <div className="rounded-lg border border-border-default bg-card px-6 py-10 text-center">
        <p className="text-sm text-text-secondary">要判断のカードはありません</p>
        <Link
          className="mt-4 inline-flex h-10 items-center gap-2 rounded-md bg-brand px-4 text-sm font-semibold text-brand-foreground transition-colors hover:bg-brand-hover"
          href="/projects"
        >
          <Plus aria-hidden className="h-4 w-4" />
          プロジェクトを開く
        </Link>
      </div>
    )
  }

  return (
    <div className="space-y-4">
      {createdTaskId && <TaskCreatedNotice taskId={createdTaskId} />}
      <div className="flex items-baseline justify-between gap-3">
        <p className="text-sm font-semibold text-text-primary">
          {inbox?.section.label ?? "要判断"}
          <span className="ml-2 text-text-muted tabular-nums">{tasks.length}</span>
        </p>
      </div>
      <div className="space-y-2">
        {tasks.map((task) => (
          <TaskInboxRow
            highlighted={task.id === createdTaskId}
            key={task.id}
            showProject
            task={task}
          />
        ))}
      </div>
    </div>
  )
}
