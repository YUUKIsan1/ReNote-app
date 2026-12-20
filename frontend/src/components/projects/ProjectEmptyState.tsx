"use client"

import { useState } from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { Info } from "lucide-react"
import { createProject } from "@/lib/api/projects"

const EXAMPLE_NAME = "オンボーディング改善"
const EXAMPLE_OUTCOME = "新しいユーザーが迷わず、最初の一歩を進められる状態をつくる。"

export function ProjectEmptyState() {
  const router = useRouter()
  const [projectName, setProjectName] = useState("")
  const [outcome, setOutcome] = useState("")
  const [creating, setCreating] = useState(false)
  const [createError, setCreateError] = useState<string | null>(null)

  async function handleCreate() {
    const name = projectName.trim()
    if (!name || creating) return

    setCreating(true)
    setCreateError(null)

    try {
      const project = await createProject({ name, outcome: outcome.trim() })
      router.push(`/projects/${project.id}`)
    } catch (error) {
      setCreateError(error instanceof Error ? error.message : "作成できませんでした")
      setCreating(false)
    }
  }

  return (
    <section aria-labelledby="project-empty-title" className="flex min-h-[calc(100dvh-11.5rem)] flex-col">
      <Link
        className="inline-flex min-h-11 min-w-11 w-fit items-center rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand text-sm text-text-secondary transition-colors hover:text-text-primary"
        href="/projects?view=list"
      >
        {"< 一覧"}
      </Link>

      <h1 className="mt-6 text-[28px] font-semibold leading-tight text-text-primary" id="project-empty-title">
        プロジェクトを作成
      </h1>
      <p className="mt-3 text-sm leading-6 text-text-secondary">
        目指すことに向けたタスクと記録を、ひとつの場所にまとめます。
      </p>

      <form
        className="mt-8 flex flex-1 flex-col"
        onSubmit={(event) => {
          event.preventDefault()
          void handleCreate()
        }}
      >
        <label className="grid gap-2.5">
          <span className="text-xs font-semibold uppercase tracking-[0.14em] text-text-muted">プロジェクト名</span>
          <input
            className="h-12 rounded-lg bg-card px-4 text-base text-text-primary md:text-sm outline-none transition-colors placeholder:text-text-muted focus:ring-2 focus:ring-brand/40"
            onChange={(event) => setProjectName(event.target.value)}
            placeholder={EXAMPLE_NAME}
            value={projectName}
          />
        </label>

        <label className="mt-6 grid gap-2.5">
          <span className="text-sm text-text-secondary">目指すこと</span>
          <textarea
            className="min-h-[120px] resize-none rounded-lg bg-card px-4 py-3.5 text-base md:text-sm leading-6 text-text-primary outline-none transition-colors placeholder:text-text-muted focus:ring-2 focus:ring-brand/40"
            onChange={(event) => setOutcome(event.target.value)}
            placeholder={EXAMPLE_OUTCOME}
            value={outcome}
          />
        </label>

        <div className="mt-auto pt-8">
          <p className="flex items-start gap-2 text-xs leading-5 text-text-muted">
            <Info aria-hidden className="mt-0.5 h-4 w-4 shrink-0" />
            タスクとドキュメントは作成後に追加できます。
          </p>

          {createError ? <p className="mt-3 text-sm text-status-failed">{createError}</p> : null}

          <button
            className="mt-5 inline-flex h-12 w-full items-center justify-center rounded-lg bg-brand px-4 text-sm font-semibold text-brand-foreground transition-colors hover:bg-brand-hover disabled:cursor-not-allowed disabled:opacity-60"
            disabled={creating || projectName.trim().length === 0}
            type="submit"
          >
            {creating ? "作成中…" : "+ プロジェクトを作成"}
          </button>
        </div>
      </form>
    </section>
  )
}
