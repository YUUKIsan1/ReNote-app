"use client"

import { LoadingRows } from "@/components/common/LoadingRows"
import { RetryLabel } from "@/components/common/ActionFeedback"
import Link from "next/link"
import { useSearchParams } from "next/navigation"
import { useTaskCreationKey } from "@/lib/tasks/use-task-creation-key"
import { useIsDesktop } from "@/lib/use-is-desktop"
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode, type Dispatch, type SetStateAction } from "react"
import { ApiException, readFreshBrowserSessionUserId } from "@/lib/api/client"
import { fetchDocumentPage } from "@/lib/api/documents"
import { fetchProject, fetchProjectTasks, updateProject } from "@/lib/api/projects"
import { fetchTask } from "@/lib/api/tasks"
import { PROJECTS_CHANGED_EVENT } from "@/lib/projects/events"
import { projectLoadErrorMessage } from "@/lib/projects/project-error"
import { trackProjectRevisited } from "@/lib/product-events"
import { createSupabaseBrowserClient } from "@/lib/supabase/client"
import { useDocumentListRevision } from "@/lib/documents/events"
import { useTaskListRevision } from "@/lib/tasks/use-task-list-revision"
import { ProjectLoadError } from "./ProjectLoadError"
import type { DocumentItem } from "@/types/document"
import type { ProjectDetail } from "@/types/project"
import type { Task } from "@/types/task"

export const PROJECT_CONTROL = "action-secondary"
type TaskFilter = "all" | "active" | "done"
export type ProjectCollection<T> = {
  items: T[]
  loading: boolean
  error: "access" | "temporary" | "created" | null
  source?: string
  more?: () => void
}
type ProjectData = {
  projectId: string; owner: string; collectionsEnabled: boolean; project: ProjectDetail | null; error: string | null
  tasks: ProjectCollection<Task>; documents: ProjectCollection<DocumentItem>; retry: () => void
  filter: TaskFilter; setFilter: (filter: TaskFilter) => void
  saveProject: (patch: Parameters<typeof updateProject>[1]) => Promise<void>
}
const Context = createContext<ProjectData | null>(null)
export const useOptionalProjectDetail = () => useContext(Context)
export function useProjectDetail() {
  const value = useOptionalProjectDetail()
  if (!value) throw new Error("Project detail context is required")
  return value
}

export function ProjectDetailProvider({ projectId, children, requireCollections = false }: { projectId: string; children: ReactNode; requireCollections?: boolean }) {
  const existing = useOptionalProjectDetail()
  return existing?.projectId === projectId ? children : <ProjectOwner projectId={projectId} requireCollections={requireCollections}>{children}</ProjectOwner>
}
function ProjectOwner({ projectId, children, requireCollections }: { projectId: string; children: ReactNode; requireCollections: boolean }) {
  const [owner, setOwner] = useState<string | null>()
  useEffect(() => {
    let active = true
    let changed = false
    const { data } = createSupabaseBrowserClient().auth.onAuthStateChange((_event, session) => {
      changed = true
      if (active) setOwner(session?.user?.id ?? null)
    })
    void readFreshBrowserSessionUserId().then((id) => { if (active && !changed) setOwner(id) })
      .catch(() => { if (active && !changed) setOwner(null) })
    return () => { active = false; data.subscription.unsubscribe() }
  }, [])
  if (owner === undefined) return <LoadingRows label="ログイン状態を確認中…" className="p-4" />
  if (!owner) return <ProjectLoadError message="ログイン状態を確認できません。ログインし直してから開いてください。" />
  return <OwnedProject key={`${owner}:${projectId}`} owner={owner} projectId={projectId} requireCollections={requireCollections}>{children}</OwnedProject>
}

function isDenied(error: unknown): error is ApiException {
  return error instanceof ApiException && (error.status === 403 || error.status === 404)
}

// One request chain per view and filter. A refresh replaces the displayed page
// atomically. Unmount, owner change and access denial invalidate even a late append.
function collectProjectItems<T extends { id: string }>(
  source: string, paged: boolean,
  fetchPage: (cursor?: string) => Promise<{ items: T[]; next_cursor?: string | null }>,
  active: () => boolean,
  set: Dispatch<SetStateAction<ProjectCollection<T>>>,
  onDenied?: (error: ApiException) => void,
  complete?: (items: T[]) => Promise<T[]>,
) {
  const seen = new Set<string>()
  const items = new Map<string, T>()
  let cursor: string | undefined
  let busy = false

  async function read() {
    if (busy || !active()) return
    busy = true
    const append = Boolean(cursor)
    set(previous => ({
      source, items: previous.source === source ? previous.items : [], loading: true, error: null,
    }))
    try {
      do {
        const page = await fetchPage(cursor)
        if (!active()) return
        if (!Array.isArray(page.items)) throw new Error("Invalid collection")
        const next = page.next_cursor
        if (next != null && (typeof next !== "string" || seen.has(next))) throw new Error("Invalid cursor")
        if (next) seen.add(next)
        cursor = next || undefined
        for (const item of page.items) items.set(item.id, item)
      } while (cursor && !paged)
      if (!append && complete) {
        try {
          const ordered = await complete([...items.values()])
          if (!active()) return
          items.clear()
          for (const item of ordered) items.set(item.id, item)
        } catch {
          if (active()) set({ source, items: [...items.values()], loading: false, error: "created", more: cursor ? read : undefined })
          return
        }
      }
      set({ source, items: [...items.values()], loading: false, error: null, more: cursor ? read : undefined })
    } catch (error) {
      if (!active()) return
      const denied = isDenied(error)
      if (denied && onDenied) return onDenied(error)
      set(previous => ({
        source, items: denied ? [] : previous.items, loading: false,
        error: denied ? "access" : "temporary", more: append && !denied ? read : undefined,
      }))
    } finally {
      busy = false
    }
  }
  void read()
}

function OwnedProject({ owner, projectId, children, requireCollections }: { owner: string; projectId: string; children: ReactNode; requireCollections: boolean }) {
  const [metadata, setMetadata] = useState<{ project: ProjectDetail | null; error: string | null }>({ project: null, error: null })
  const [tasks, setTasks] = useState<ProjectCollection<Task>>({ items: [], loading: true, error: null })
  const [documents, setDocuments] = useState<ProjectCollection<DocumentItem>>({ items: [], loading: true, error: null })
  const [attempt, setAttempt] = useState(0)
  const revision = useTaskListRevision()
  const documentRevision = useDocumentListRevision()
  const tracked = useRef(false)
  const accessVersion = useRef(0)
  const completedCreation = useRef<string | null>(null)
  const revokeAccess = useCallback((error: ApiException) => {
    accessVersion.current += 1
    completedCreation.current = null
    setTasks({ items: [], loading: true, error: null })
    setDocuments({ items: [], loading: true, error: null })
    setMetadata({ project: null, error: projectLoadErrorMessage(error) })
  }, [])
  const isDesktop = useIsDesktop()
  const searchParams = useSearchParams()
  const view = searchParams.get("view")
  // The list may survive navigation while the create screen emits its mutation event.
  const creationKey = useTaskCreationKey(searchParams.get("created"))
  const [selection, setSelection] = useState<{ creationKey: string | null; value: TaskFilter }>({ creationKey, value: "all" })
  const filter = selection.creationKey === creationKey ? selection.value : "all"
  const setFilter = (value: TaskFilter) => setSelection({ creationKey, value })
  const desktopWork = !requireCollections && isDesktop && !["overview", "documents", "outputs"].includes(view ?? "")
  const collectionsEnabled = metadata.project !== null && !desktopWork
  // A legacy Worker needs complete collections to compute deadlines and counts.
  const paged = metadata.project?.document_count !== undefined
  const pane = !paged ? "legacy" : view === "overview" ? "overview"
    : view === "documents" || view === "outputs" ? "documents" : "inbox"
  const taskSource = pane === "inbox" ? filter : pane
  useEffect(() => {
    const refresh = () => setAttempt((n) => n + 1)
    window.addEventListener(PROJECTS_CHANGED_EVENT, refresh)
    return () => window.removeEventListener(PROJECTS_CHANGED_EVENT, refresh)
  }, [])
  useEffect(() => {
    let active = true
    const version = accessVersion.current
    void fetchProject(projectId, owner).then(project => {
      if (!active || accessVersion.current !== version) return
      if (project.id !== projectId) throw new Error("Project mismatch")
      setMetadata({ project, error: null })
      if (!tracked.current) { tracked.current = true; trackProjectRevisited(projectId) }
    }).catch((error: unknown) => {
      if (!active || accessVersion.current !== version) return
      if (isDenied(error)) return revokeAccess(error)
      setMetadata(previous => ({ ...previous, error: projectLoadErrorMessage(error) }))
    })
    return () => { active = false }
  }, [owner, projectId, revision, attempt, creationKey, documentRevision, revokeAccess])
  useEffect(() => {
    if (!collectionsEnabled) return
    let active = true
    const version = accessVersion.current
    const scope = pane === "overview" ? "next" : pane === "documents" ? "references"
      : taskSource === "active" ? "active" : undefined
    collectProjectItems<Task>(taskSource, pane !== "legacy", async cursor => {
      const page = await fetchProjectTasks(projectId, {
        limit: pane === "legacy" ? 100 : pane === "overview" ? 1 : 20, cursor, scope,
        status: taskSource === "done" ? "approved" : undefined,
      }, owner)
      if (page.project.id !== projectId) throw new Error("Project mismatch")
      return { items: page.tasks, next_cursor: page.next_cursor }
    }, () => active && accessVersion.current === version, setTasks, revokeAccess, async items => {
      if ((pane !== "legacy" && taskSource !== "all") || !creationKey || !/^[1-9][0-9]{0,18}$/.test(creationKey) || BigInt(creationKey) > BigInt("9223372036854775807") || completedCreation.current === creationKey) return items
      if (items.some(task => task.id === creationKey)) { completedCreation.current = creationKey; return items }
      // A saved link may outlive the task. Its absence says nothing about membership.
      const created = await fetchTask(creationKey, owner).catch(error => {
        if (isDenied(error)) return null
        throw error
      })
      if (!active || accessVersion.current !== version) return items
      if (!created) { completedCreation.current = creationKey; return items }
      if (created.id !== creationKey || created.project_id !== projectId) throw new Error("Created Task mismatch")
      completedCreation.current = creationKey
      return [created, ...items]
    })
    return () => { active = false }
  }, [owner, projectId, revision, attempt, collectionsEnabled, creationKey, pane, taskSource, revokeAccess])
  useEffect(() => {
    if (!collectionsEnabled || pane === "inbox") return
    let active = true
    const version = accessVersion.current
    const limit = pane === "overview" ? 2 : pane === "documents" ? 20 : 50
    collectProjectItems<DocumentItem>(pane, pane !== "legacy", async cursor => {
      const page = await fetchDocumentPage({ project_id: projectId, document_kind: "knowledge", closed: "exclude", limit, cursor }, owner)
      return { items: page.documents.filter(item => item.project?.id === projectId), next_cursor: pane === "overview" ? null : page.next_cursor }
    }, () => active && accessVersion.current === version, setDocuments)
    return () => { active = false }
  }, [owner, projectId, attempt, documentRevision, collectionsEnabled, pane])
  const retry = () => { setMetadata((previous) => ({ ...previous, error: null })); setAttempt((n) => n + 1) }
  async function saveProject(patch: Parameters<typeof updateProject>[1]) {
    const version = accessVersion.current
    const project = await updateProject(projectId, patch, owner)
    if (accessVersion.current !== version) return
    if (project.id !== projectId) throw new Error("Project mismatch")
    setMetadata({ project, error: null })
  }
  if (metadata.error && !metadata.project) return <div><ProjectLoadError message={metadata.error} /><div className="px-4 text-center"><button className={PROJECT_CONTROL} onClick={retry}><RetryLabel /></button></div></div>
  if (!metadata.project) return <LoadingRows label="プロジェクトを読み込み中…" className="mx-auto max-w-[1120px] p-4" />
  const pending = { items: [], loading: true, error: null }
  return <Context.Provider value={{
    projectId, owner, collectionsEnabled, ...metadata, filter, setFilter, retry, saveProject,
    tasks: tasks.source === taskSource ? tasks : pending,
    documents: documents.source === pane ? documents : pending,
  }}>{children}</Context.Provider>
}

export function ProjectCollectionNotice({ collection, kind }: { collection: ProjectCollection<unknown>; kind: "tasks" | "documents" }) {
  const { retry } = useProjectDetail()
  if (collection.error === "access") return <div role="alert" className="space-y-3 text-sm text-text-secondary">
    <p>{kind === "documents" ? "このプロジェクトのドキュメントを表示する権限がないか、プロジェクトが削除されています。ドキュメント一覧はプロジェクトのオーナーのみ表示できます。" : "このプロジェクトのタスクを表示できません。アクセス権を確認してください。"}</p>
    <Link className={PROJECT_CONTROL} href="/projects?view=list">プロジェクト一覧へ戻る</Link>
  </div>
  if (collection.error === "created") return <div role="alert" className="space-y-3 text-sm text-text-secondary"><p>追加したタスクをまだ一覧に表示できません。取得済みのタスクは残しています。</p><button className={PROJECT_CONTROL} onClick={retry}><RetryLabel /></button></div>
  if (collection.error) return <div role="alert" className="space-y-3 text-sm text-text-secondary"><p>一覧を取得できません。通信状態を確認して、もう一度お試しください。</p><button className={PROJECT_CONTROL} onClick={collection.more ?? retry}><RetryLabel /></button></div>
  if (collection.loading) return <LoadingRows label="読み込み中…" rows={collection.items.length ? 1 : 3} />
  return null
}
