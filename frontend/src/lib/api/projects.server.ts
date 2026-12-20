import { serverApiFetch } from "@/lib/api/server"
import type { Project, ProjectDetail, ProjectTaskFilters, ProjectTasks } from "@/types/project"

function projectTaskQuery(filters: ProjectTaskFilters = {}) {
  const params = new URLSearchParams()

  if (filters.status) params.set("status", filters.status)
  if (filters.delegation_type) params.set("delegation_type", filters.delegation_type)
  if (filters.status_option_id) params.set("status_option_id", filters.status_option_id)
  if (filters.limit) params.set("limit", String(filters.limit))
  if (filters.cursor) params.set("cursor", filters.cursor)
  if (filters.view) params.set("view", filters.view)

  const query = params.toString()
  return query ? `?${query}` : ""
}

export async function fetchProjectsServer(): Promise<Project[]> {
  const data = await serverApiFetch<{ projects: Project[] }>("/api/v1/projects", {
    cache: "no-store",
  })

  return data.projects
}

export async function fetchProjectServer(id: string): Promise<ProjectDetail> {
  const data = await serverApiFetch<{ project: ProjectDetail }>(`/api/v1/projects/${id}`, {
    cache: "no-store",
  })

  return data.project
}

export async function fetchProjectTasksServer(
  id: string,
  filters: ProjectTaskFilters = {},
): Promise<ProjectTasks> {
  return serverApiFetch<ProjectTasks>(`/api/v1/projects/${id}/tasks${projectTaskQuery(filters)}`, {
    cache: "no-store",
  })
}
