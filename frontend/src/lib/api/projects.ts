import { resolveConfiguredApiBaseUrl } from "@/lib/api/api-routing"
import { ApiException, apiFetch, apiFetchForOwner, readFreshBrowserSessionUserId } from "@/lib/api/client"
import { createLoginPath, isPublicReaderPath } from "@/lib/auth/redirects"
import { invalidateTaskList } from "@/lib/api/tasks"
import { excludeDeletedProjects, rememberDeletedProject } from "@/lib/projects/deleted-projects"
import { createdProjectIds, rememberCreatedProject, forgetCreatedProject } from "@/lib/projects/created-projects"
import { PROJECTS_CHANGED_EVENT } from "@/lib/projects/events"
import type {
  Project,
  ProjectBoardSettings,
  ProjectDetail,
  ProjectInbox,
  ProjectListItem,
  ProjectTaskFilters,
  ProjectTasks,
  ProjectTimeline,
} from "@/types/project"
import type { Task } from "@/types/task"
import type { ProjectStatusCategory, ProjectStatusColor, ProjectStatusOption } from "@/types/task"

export interface ProjectInvitePreview {
  token: string
  project: { id: string; name: string; description: string; owner_name: string }
}
export interface ProjectInvite {
  token: string
  created_at: string
}
let projectsRequest: Promise<ProjectListItem[]> | null = null
let projectListGeneration = 0
function invalidateProjectList() {
  projectListGeneration += 1
  projectsRequest = null
}
function notifyProjectsChanged() {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(PROJECTS_CHANGED_EVENT))
}
function sessionChanged() {
  return new ApiException(0, { code: "session_mismatch", message: "ログイン中のアカウントが変わりました。再読み込みしてください" })
}
function authenticationRequired() {
  if (typeof window !== "undefined" && window.location.pathname !== "/login" && !isPublicReaderPath(window.location.pathname)) {
    window.location.assign(createLoginPath(`${window.location.pathname}${window.location.search}`))
  }
  return new ApiException(401, { code: "authentication_required", message: "ログイン状態を確認できません。ログインし直してください。" })
}
async function readProjectList(query: string): Promise<ProjectListItem[]> {
  const owner = await readFreshBrowserSessionUserId()
  if (!owner) throw authenticationRequired()
  const path = `/api/v1/projects${query}`
  const data = await apiFetchForOwner<{ projects: ProjectListItem[] }>(path, owner, { cache: "no-store" })
  // A stale list can omit a just-created Project. Verify only confirmed POST
  // IDs through the existing owner-bound detail endpoint; never invent a row.
  const projects = [...data.projects]
  if (!query) {
    const pending = excludeDeletedProjects(owner, createdProjectIds(owner).map(id => ({ id })))
    const added = await Promise.all(pending.filter(({ id }) => !projects.some(project => project.id === id)).map(async ({ id }) => {
      try {
        const project = await fetchProject(id, owner)
        if (project.id !== id) throw new Error("Project mismatch")
        return project
      } catch (error) {
        if (error instanceof ApiException && (error.status === 403 || error.status === 404)) forgetCreatedProject(owner, id)
        // Supplementation is best-effort. Keep the ID for the next read, but
        // never hide authentication, owner or response-integrity failures.
        else if (error instanceof ApiException && (
          (error.status >= 500 && error.status < 600) ||
          (error.status === 0 && error.error.code === "network_error")
        )) return null
        else throw error
        return null
      }
    }))
    projects.unshift(...added.filter((project): project is ProjectDetail => project !== null).reverse())
  }
  const currentOwner = await readFreshBrowserSessionUserId()
  if (!currentOwner) throw authenticationRequired()
  if (currentOwner !== owner) throw sessionChanged()
  return excludeDeletedProjects(owner, projects)
}

function projectQuery(filters: { q?: string; limit?: number } = {}) {
  const params = new URLSearchParams()
  if (filters.q?.trim()) params.set("q", filters.q.trim())
  if (filters.limit) params.set("limit", String(filters.limit))
  const query = params.toString()
  return query ? `?${query}` : ""
}

function projectTaskQuery(filters: ProjectTaskFilters = {}) {
  const params = new URLSearchParams()
  if (filters.status) params.set("status", filters.status)
  if (filters.delegation_type) params.set("delegation_type", filters.delegation_type)
  if (filters.status_option_id) params.set("status_option_id", filters.status_option_id)
  if (filters.limit) params.set("limit", String(filters.limit))
  if (filters.cursor) params.set("cursor", filters.cursor)
  if (filters.view) params.set("view", filters.view)
  if (filters.scope) params.set("scope", filters.scope)
  const query = params.toString()
  return query ? `?${query}` : ""
}
export async function fetchProjects(filters: { q?: string; limit?: number } = {}): Promise<ProjectListItem[]> {
  const query = projectQuery(filters)
  if (query) return readProjectList(query)
  if (!projectsRequest) {
    const generation = projectListGeneration
    projectsRequest = readProjectList("").finally(() => {
      if (generation === projectListGeneration) projectsRequest = null
    })
  }
  return projectsRequest
}
export async function createProject(input: { name: string; description?: string; outcome?: string }): Promise<ProjectDetail> {
  const owner = await readFreshBrowserSessionUserId()
  if (!owner) throw authenticationRequired()
  const project = (await apiFetchForOwner<{ project: ProjectDetail }>("/api/v1/projects", owner, { method: "POST", body: JSON.stringify({ project: input }) })).project
  rememberCreatedProject(owner, project.id)
  invalidateProjectList()
  notifyProjectsChanged()
  const currentOwner = await readFreshBrowserSessionUserId()
  if (!currentOwner) throw authenticationRequired()
  if (currentOwner !== owner) throw sessionChanged()
  return project
}
export async function deleteProject(id: string): Promise<void> {
  const owner = await readFreshBrowserSessionUserId()
  if (!owner) throw authenticationRequired()
  try {
    await apiFetchForOwner<void>(`/api/v1/projects/${encodeURIComponent(id)}`, owner, { method: "DELETE", cache: "no-store" })
  } catch (error) {
    if (error instanceof ApiException && error.status === 404) {
      forgetCreatedProject(owner, id)
      invalidateProjectList()
      invalidateTaskList()
      notifyProjectsChanged()
    }
    throw error
  }
  rememberDeletedProject(owner, id)
  forgetCreatedProject(owner, id)
  invalidateProjectList()
  invalidateTaskList()
  // A confirmed DELETE has no private response to apply. Keep its success
  // across a session change; the caller reloads the list for the current owner.
  notifyProjectsChanged()
}
export async function fetchProject(id: string, expectedUserId?: string): Promise<ProjectDetail> {
  const path = `/api/v1/projects/${encodeURIComponent(id)}`
  const data = expectedUserId !== undefined
    ? await apiFetchForOwner<{ project: ProjectDetail }>(path, expectedUserId, { cache: "no-store" })
    : await apiFetch<{ project: ProjectDetail }>(path, { cache: "no-store" })
  return data.project
}
export async function updateProject(id: string, input: { name?: string; description?: string; outcome?: string; board_settings?: ProjectBoardSettings; completed?: boolean }, expectedUserId?: string): Promise<ProjectDetail> {
  const path = `/api/v1/projects/${encodeURIComponent(id)}`
  const body = JSON.stringify({ project: input })
  const project = (expectedUserId !== undefined
    ? await apiFetchForOwner<{ project: ProjectDetail }>(path, expectedUserId, { method: "PATCH", body })
    : await apiFetch<{ project: ProjectDetail }>(path, { method: "PATCH", body })).project
  invalidateProjectList()
  notifyProjectsChanged()
  return project
}
export async function fetchProjectInbox(id: string): Promise<ProjectInbox> {
  return apiFetch<ProjectInbox>(`/api/v1/projects/${id}/inbox`, { cache: "no-store" })
}
export async function updateProjectBoardOrder(id: string, input: { moved_task_id: string; target_section_key: string; task_ids: string[] }): Promise<Task> {
  return (await apiFetch<{ task: Task }>(`/api/v1/projects/${id}/board_order`, { method: "PATCH", body: JSON.stringify(input) })).task
}
export async function fetchProjectTasks(id: string, filters: ProjectTaskFilters = {}, expectedUserId?: string): Promise<ProjectTasks> {
  const path = `/api/v1/projects/${encodeURIComponent(id)}/tasks${projectTaskQuery(filters)}`
  return expectedUserId !== undefined
    ? apiFetchForOwner<ProjectTasks>(path, expectedUserId, { cache: "no-store" })
    : apiFetch<ProjectTasks>(path, { cache: "no-store" })
}
export async function createProjectStatusOption(id: string, input: { name: string; category: ProjectStatusCategory; color: ProjectStatusColor }): Promise<ProjectStatusOption> {
  return (await apiFetch<{ status_option: ProjectStatusOption }>(`/api/v1/projects/${id}/status_options`, { method: "POST", body: JSON.stringify({ status_option: input }) })).status_option
}
export async function updateProjectStatusOption(id: string, optionId: string, input: Partial<{ name: string; category: ProjectStatusCategory; color: ProjectStatusColor; position: number }>): Promise<ProjectStatusOption> {
  return (await apiFetch<{ status_option: ProjectStatusOption }>(`/api/v1/projects/${id}/status_options/${optionId}`, { method: "PATCH", body: JSON.stringify({ status_option: input }) })).status_option
}
export async function reorderProjectStatusOptions(id: string, statusOptionIds: string[]): Promise<ProjectStatusOption[]> {
  return (await apiFetch<{ status_options: ProjectStatusOption[] }>(`/api/v1/projects/${id}/status_options/reorder`, { method: "PATCH", body: JSON.stringify({ status_option_ids: statusOptionIds }) })).status_options
}
export async function deleteProjectStatusOption(id: string, optionId: string): Promise<void> {
  await apiFetch<void>(`/api/v1/projects/${id}/status_options/${optionId}`, { method: "DELETE" })
}
export async function createProjectInvite(id: string): Promise<ProjectInvite> {
  return (await apiFetch<{ invite: ProjectInvite }>(`/api/v1/projects/${id}/invite`, { method: "POST" })).invite
}
export async function fetchProjectInvitePreview(token: string): Promise<ProjectInvitePreview> {
  const path = `/api/v1/project-invites/${encodeURIComponent(token)}`
  const response = await fetch(`${resolveConfiguredApiBaseUrl(path)}${path}`, { cache: "no-store" })
  if (!response.ok) throw new Error(response.status === 404 ? "招待リンクが無効です" : "招待情報を取得できませんでした")
  return (await response.json() as { invite: ProjectInvitePreview }).invite
}
export async function joinProjectInvite(token: string): Promise<{ project: Pick<Project, "id" | "name">; already_member: boolean }> {
  return apiFetch(`/api/v1/project-invites/${encodeURIComponent(token)}/join`, { method: "POST" })
}

export async function fetchProjectTimeline(): Promise<ProjectTimeline> {
  const owner = await readFreshBrowserSessionUserId()
  if (!owner) throw authenticationRequired()
  const data = await apiFetchForOwner<ProjectTimeline>("/api/v1/projects/timeline", owner, { cache: "no-store" })
  const currentOwner = await readFreshBrowserSessionUserId()
  if (!currentOwner) throw authenticationRequired()
  if (currentOwner !== owner) throw sessionChanged()
  return data
}
