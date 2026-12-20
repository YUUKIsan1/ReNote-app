"use client"

import { Suspense } from "react"
import { useSearchParams } from "next/navigation"
import { NewTaskClient } from "@/components/tasks/NewTaskClient"
import { ProjectShell } from "@/components/projects/ProjectShell"
import { ProjectLoadError } from "@/components/projects/ProjectLoadError"
import { parseProjectView } from "@/lib/projects/project-view"
import { projectLoadErrorMessage } from "@/lib/projects/project-error"
import { fetchProject } from "@/lib/api/projects"
import { useEffect, useState } from "react"
import type { ProjectStatusOption } from "@/types/task"
import { PageLoading } from "@/components/common/PageLoading"

function ProjectNewTaskContent({ projectId }: { projectId: string }) {
  const searchParams = useSearchParams()
  const returnView = parseProjectView(searchParams.get("view"))
  const [projectName, setProjectName] = useState("")
  const [outcome, setOutcome] = useState("")
  const [canManageInvite, setCanManageInvite] = useState(false)
  const [statusOptions, setStatusOptions] = useState<ProjectStatusOption[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let active = true

    fetchProject(projectId)
      .then((project) => {
        if (!active) return
        setProjectName(project.name)
        setOutcome(project.outcome)
        setCanManageInvite(project.can_manage_invite)
        setStatusOptions(project.status_options)
        setError(null)
      })
      .catch((fetchError: unknown) => {
        if (active) {
          setError(projectLoadErrorMessage(fetchError))
        }
      })
      .finally(() => {
        if (active) setLoading(false)
      })

    return () => {
      active = false
    }
  }, [projectId])

  if (loading) {
    return <PageLoading label="プロジェクトを読み込み中…" />
  }

  if (error) {
    return <ProjectLoadError message={error} />
  }

  return (
    <ProjectShell
      activeView={returnView}
      outcome={outcome}
      projectId={projectId}
      projectName={projectName}
      canManageInvite={canManageInvite}
      statusOptions={statusOptions}
    >
      <NewTaskClient
        statusOptions={statusOptions}
        fixedProjectId={projectId}
        projectName={projectName}
      />
    </ProjectShell>
  )
}

export function ProjectNewTaskClient({ projectId }: { projectId: string }) {
  return (
    <Suspense fallback={null}>
      <ProjectNewTaskContent key={projectId} projectId={projectId} />
    </Suspense>
  )
}
