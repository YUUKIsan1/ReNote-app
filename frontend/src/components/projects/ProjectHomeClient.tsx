"use client"

import { RetryLabel } from "@/components/common/ActionFeedback"
import { useSearchParams } from "next/navigation"
import { useCallback, useEffect, useRef, useState } from "react"
import { ProjectTimelineClient } from "@/components/projects/ProjectTimelineClient"
import { ProjectListClient } from "@/components/projects/ProjectListClient"
import { DetachedTemplates } from "@/components/templates/TemplateControls"
import { ProjectEmptyState } from "@/components/projects/ProjectEmptyState"
import { fetchProjects } from "@/lib/api/projects"
import { PROJECTS_CHANGED_EVENT } from "@/lib/projects/events"
import { projectHomeScreen } from "@/lib/projects/home-view"
import type { ProjectListItem } from "@/types/project"

export function ProjectHomeClient() {
  const searchParams = useSearchParams()
  const showTimeline = searchParams.get("view") === "timeline"
  const showCreate = searchParams.get("view") === "create"
  const [projects, setProjects] = useState<ProjectListItem[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const requestVersion = useRef(0)
  const screen = projectHomeScreen({
    error,
    loading,
    showCreate,
  })

  const startHomeLoad = useCallback((isActive: () => boolean = () => true) => {
    const version = ++requestVersion.current
    const projectsPromise = fetchProjects()

    projectsPromise
      .then((nextProjects) => {
        if (!isActive() || version !== requestVersion.current) return
        setProjects(nextProjects)
        setError(null)
      })
      .catch(() => {
        if (!isActive() || version !== requestVersion.current) return
        console.error("[projects] failed to load home")
        setError("プロジェクトを読み込めませんでした")
      })
      .finally(() => {
        if (isActive() && version === requestVersion.current) setLoading(false)
      })
  }, [])

  function load() {
    setLoading(true)
    setError(null)
    startHomeLoad()
  }

  useEffect(() => {
    if (showCreate || showTimeline) return
    let active = true
    startHomeLoad(() => active)

    function reload() {
      startHomeLoad(() => active)
    }

    window.addEventListener(PROJECTS_CHANGED_EVENT, reload)
    window.addEventListener("pageshow", reload)
    window.addEventListener("popstate", reload)
    return () => {
      active = false
      window.removeEventListener(PROJECTS_CHANGED_EVENT, reload)
      window.removeEventListener("pageshow", reload)
      window.removeEventListener("popstate", reload)
    }
  }, [startHomeLoad, showCreate, showTimeline])

  if (showTimeline) return <ProjectTimelineClient />

  if (screen === "loading") {
    return (
      <div className="mx-auto w-full max-w-[720px] px-4 py-6 sm:px-6 sm:py-8">
        <div className="h-24 rounded-xl border border-border-default bg-card" />
        <div className="mt-6 space-y-3">
          {[0, 1, 2].map((item) => (
            <div className="h-16 animate-pulse rounded-xl border border-border-default bg-card" key={item} />
          ))}
        </div>
      </div>
    )
  }

  if (screen === "error") {
    return (
      <div className="mx-auto w-full max-w-[720px] px-4 py-6 sm:px-6 sm:py-8">
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-status-failed/30 bg-status-failed/10 p-3 text-sm text-status-failed">
          <p>{error}</p>
          <button className="action-secondary" onClick={load} type="button">
            <RetryLabel />
          </button>
        </div>
      </div>
    )
  }

  if (screen === "create") {
    return (
      <div className="mx-auto flex w-full max-w-[720px] flex-1 px-4 pb-8 pt-4 sm:px-6 sm:pt-6">
        <div className="w-full">
          <ProjectEmptyState />
        </div>
      </div>
    )
  }

  return <>
    <ProjectListClient initialProjects={projects} />
    <DetachedTemplates />
  </>
}
