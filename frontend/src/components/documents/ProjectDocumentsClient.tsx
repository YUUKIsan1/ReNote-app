"use client"

import { useEffect, useState } from "react"
import { DocumentsClient } from "@/components/documents/DocumentsClient"
import { ProjectShell } from "@/components/projects/ProjectShell"
import { fetchProject, updateProject } from "@/lib/api/projects"
import type { ProjectDetail } from "@/types/project"

export function ProjectDocumentsClient({ projectId }: { projectId: string }) {
  return <ProjectDocumentsContent key={projectId} projectId={projectId} />
}

function ProjectDocumentsContent({ projectId }: { projectId: string }) {
  const [project, setProject] = useState<ProjectDetail | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let active = true

    fetchProject(projectId)
      .then((nextProject) => {
        if (!active) return
        setProject(nextProject)
        setError(null)
      })
      .catch((fetchError: unknown) => {
        if (active) {
          setError(fetchError instanceof Error ? fetchError.message : "プロジェクトを読み込めませんでした")
        }
      })
      .finally(() => {
        if (active) setLoading(false)
      })

    return () => {
      active = false
    }
  }, [projectId])

  async function handleOutcomeSave(outcome: string) {
    setProject(await updateProject(projectId, { outcome }))
  }

  if (error) {
    return (
      <div className="mx-auto w-full max-w-[1120px] px-5 py-6 md:px-8">
        <div className="rounded-lg border border-status-failed/30 bg-status-failed/10 p-5 text-sm text-status-failed">
          {error ?? "プロジェクトを読み込めませんでした"}
        </div>
      </div>
    )
  }

  return (
    <ProjectShell
      canManageInvite={project?.can_manage_invite}
      metadataLoading={loading}
      onOutcomeSave={project ? handleOutcomeSave : undefined}
      outcome={project?.outcome ?? ""}
      projectId={projectId}
      projectName={project?.name ?? ""}
      statusOptions={project?.status_options}
    >
      <div className="mb-5">
        <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.16em] text-text-muted">ドキュメント</p>
        <h2 className="mt-1 text-lg font-semibold text-text-primary">重要な記事</h2>
        <p className="mt-1 max-w-2xl text-sm leading-6 text-text-secondary">
          このプロジェクトに関する重要な記事を書く場所です。個々のタスクの詳細はタスクの中に残します。
        </p>
      </div>
      <DocumentsClient embedded projectId={projectId} />
    </ProjectShell>
  )
}
