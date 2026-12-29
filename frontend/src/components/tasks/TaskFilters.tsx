"use client"

import Link from "next/link"
import { useEffect, useState, type ReactNode } from "react"
import { usePathname, useRouter, useSearchParams } from "next/navigation"
import { SlidersHorizontal, X } from "lucide-react"
import { fetchProjects } from "@/lib/api/projects"
import type { Project } from "@/types/project"
import type { DelegationType, TaskStatus } from "@/types/task"

const statusOptions: { value: "" | TaskStatus; label: string }[] = [
  { value: "", label: "すべての状態" },
  { value: "waiting_approval", label: "承認待ち" },
  { value: "in_progress", label: "実行中" },
  { value: "revising", label: "修正中" },
  { value: "approved", label: "承認済" },
  { value: "pending", label: "待機中" },
  { value: "failed", label: "失敗" },
]

const typeOptions: { value: "" | DelegationType; label: string }[] = [
  { value: "", label: "すべての種別" },
  { value: "research", label: "リサーチ" },
  { value: "draft", label: "下書き" },
  { value: "code", label: "コード" },
  { value: "review", label: "レビュー" },
  { value: "other", label: "その他" },
]

const fieldClass =
  "h-11 w-full rounded-lg border border-border-default md:h-10 bg-primary px-3 text-sm text-text-primary outline-none transition-colors focus:border-brand/60 focus:ring-2 focus:ring-brand/15 disabled:text-text-muted"

export function TaskFilters({
  projectId,
  showStatusTabs = true,
  statusSlot = null,
}: {
  projectId?: string
  showStatusTabs?: boolean
  statusSlot?: ReactNode
}) {
  const router = useRouter()
  const pathname = usePathname()
  const searchParams = useSearchParams()
  const [projects, setProjects] = useState<Project[]>([])
  const [projectsLoading, setProjectsLoading] = useState(!projectId)
  const [filtersOpen, setFiltersOpen] = useState(false)
  const hasSecondaryFilters =
    Boolean(searchParams.get("delegation_type")) ||
    (!projectId && Boolean(searchParams.get("project_id"))) ||
    Boolean(searchParams.get("status")) || Boolean(searchParams.get("status_option_id"))

  useEffect(() => {
    if (projectId) return

    let active = true

    fetchProjects()
      .then((data) => {
        if (active) setProjects(data)
      })
      .catch((error: unknown) => {
        console.warn("[projects] failed to fetch project options", error)
      })
      .finally(() => {
        if (active) setProjectsLoading(false)
      })

    return () => {
      active = false
    }
  }, [projectId])

  function hrefFor(key: string, value: string) {
    const params = new URLSearchParams(searchParams.toString())
    // A create notice pins its task even when it falls outside the new filters.
    if (!projectId) {
      params.delete("created")
      params.delete("status_mismatch")
    }

    if (value) {
      params.set(key, value)
    } else {
      params.delete(key)
    }

    const query = params.toString()
    return query ? `${pathname}?${query}` : pathname
  }

  function updateParam(key: string, value: string) {
    router.push(hrefFor(key, value))
  }

  function clearSecondaryFiltersHref() {
    const params = new URLSearchParams(searchParams.toString())
    params.delete("delegation_type")
    params.delete("status")
    params.delete("status_option_id")
    if (!projectId) params.delete("project_id")
    const query = params.toString()
    return query ? `${pathname}?${query}` : pathname
  }

  const statusPanel = statusSlot ?? (showStatusTabs ? (
    <label className="block">
      <span className="sr-only">状態</span>
      <select
        className={fieldClass}
        onChange={(event) => updateParam("status", event.target.value)}
        value={searchParams.get("status") ?? ""}
      >
        {statusOptions.map((option) => (
          <option key={option.value || "all"} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </label>
  ) : null)

  return (
    <>
      <div className="md:hidden">
        <button
          aria-expanded={filtersOpen}
          className="inline-flex h-11 items-center gap-1.5 rounded-lg border border-border-default bg-card px-4 text-sm font-semibold text-text-secondary transition-colors hover:bg-hover hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
          onClick={() => setFiltersOpen((current) => !current)}
          type="button"
        >
          <SlidersHorizontal aria-hidden className="h-4 w-4" />
          絞り込み{hasSecondaryFilters ? "（適用中）" : ""}
        </button>
      </div>
      <div className={`${filtersOpen ? "" : "hidden "}rounded-lg border border-border-default bg-card p-3 md:block`}>
        <div className="mb-2 flex items-center justify-between gap-2">
          <p className="text-xs font-semibold text-text-muted">絞り込み</p>
          {hasSecondaryFilters && (
            <Link
              className="inline-flex items-center gap-1 text-xs font-medium text-text-muted transition-colors hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
              href={clearSecondaryFiltersHref()}
            >
              <X aria-hidden className="h-3.5 w-3.5" />
              クリア
            </Link>
          )}
        </div>
        <div className="flex flex-col gap-2">
          <label className="block">
            <span className="sr-only">種別</span>
            <select
              className={fieldClass}
              onChange={(event) => updateParam("delegation_type", event.target.value)}
              value={searchParams.get("delegation_type") ?? ""}
            >
              {typeOptions.map((option) => (
                <option key={option.value || "all"} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
          {!projectId && (
            <label className="block">
              <span className="sr-only">プロジェクト</span>
              <select
                className={fieldClass}
                disabled={projectsLoading}
                onChange={(event) => updateParam("project_id", event.target.value)}
                value={searchParams.get("project_id") ?? ""}
              >
                <option value="">{projectsLoading ? "読み込み中" : "すべてのプロジェクト"}</option>
                {projects.map((project) => (
                  <option key={project.id} value={project.id}>
                    {project.name}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
      </div>
      {statusPanel ? (
        <div className={`${filtersOpen ? "" : "hidden "}rounded-lg border border-border-default bg-card p-3 md:block`}>
          <p className="mb-2 text-xs font-semibold text-text-muted">ステータス</p>
          {statusPanel}
        </div>
      ) : null}
    </>
  )
}
