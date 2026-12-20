"use client"

import Link from "next/link"
import { useSearchParams } from "next/navigation"
import { useTaskCreationKey } from "@/lib/tasks/use-task-creation-key"
import { useIsDesktop } from "@/lib/use-is-desktop"
import { createContext, useContext, useEffect, useRef, useState, type ReactNode, type Dispatch, type SetStateAction } from "react"
import { ApiException, readFreshBrowserSessionUserId } from "@/lib/api/client"
import { fetchDocumentPage } from "@/lib/api/documents"
import { fetchProject, fetchProjectTasks, updateProject } from "@/lib/api/projects"
import { fetchTask } from "@/lib/api/tasks"
import { PROJECTS_CHANGED_EVENT } from "@/lib/projects/events"
import { projectLoadErrorMessage } from "@/lib/projects/project-error"
import { trackProjectRevisited } from "@/lib/product-events"
import { createSupabaseBrowserClient } from "@/lib/supabase/client"
import { useTaskListRevision } from "@/lib/tasks/use-task-list-revision"
import { ProjectLoadError } from "./ProjectLoadError"
import type { DocumentItem } from "@/types/document"
import type { ProjectDetail } from "@/types/project"
import type { Task } from "@/types/task"

export const PROJECT_CONTROL = "inline-flex min-h-11 min-w-11 items-center justify-center gap-2 rounded-lg border border-border-default px-3 text-sm font-medium text-text-primary hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
export type ProjectCollection<T> = { items: T[]; loading: boolean; error: "access" | "temporary" | "created" | null }
type ProjectData = {
  projectId: string; owner: string; collectionsEnabled: boolean; project: ProjectDetail | null; error: string | null
  tasks: ProjectCollection<Task>; documents: ProjectCollection<DocumentItem>; retry: () => void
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
  if (owner === undefined) return <p role="status" className="p-4 text-sm text-text-secondary">ログイン状態を確認中…</p>
  if (!owner) return <ProjectLoadError message="ログイン状態を確認できません。ログインし直してから開いてください。" />
  return <OwnedProject key={`${owner}:${projectId}`} owner={owner} projectId={projectId} requireCollections={requireCollections}>{children}</OwnedProject>
}

async function readPages<T extends { id: string }>(
  fetchPage: (cursor?: string) => Promise<{ items: T[]; next_cursor?: string | null }>,
  active: () => boolean,
): Promise<T[]> {
  const seen = new Set<string>()
  const items = new Map<string, T>()
  let cursor: string | undefined
  do {
    if (cursor) { if (seen.has(cursor)) throw new Error("Repeated cursor"); seen.add(cursor) }
    const page = await fetchPage(cursor)
    if (!active()) return []
    if (!Array.isArray(page.items)) throw new Error("Invalid collection")
    for (const item of page.items) items.set(item.id, item)
    if (page.next_cursor != null && typeof page.next_cursor !== "string") throw new Error("Invalid cursor")
    cursor = page.next_cursor || undefined
  } while (cursor && active())
  return [...items.values()]
}

async function collectProjectItems<T extends { id: string }>(
  fetchPage: Parameters<typeof readPages<T>>[0], active: () => boolean,
  set: Dispatch<SetStateAction<ProjectCollection<T>>>,
  complete?: (items: T[]) => Promise<T[]>,
) {
  set(previous => ({ ...previous, loading: true, error: null }))
  try {
    let items = await readPages(fetchPage, active)
    if (!active()) return
    if (complete) {
      try { items = await complete(items) }
      catch { if (active()) set({ items, loading: false, error: "created" }); return }
    }
    if (active()) set({ items, loading: false, error: null })
  } catch (error) {
    if (!active()) return
    const denied = error instanceof ApiException && (error.status === 403 || error.status === 404)
    set(previous => ({ items: denied ? [] : previous.items, loading: false, error: denied ? "access" : "temporary" }))
  }
}

function OwnedProject({ owner, projectId, children, requireCollections }: { owner: string; projectId: string; children: ReactNode; requireCollections: boolean }) {
  const [metadata, setMetadata] = useState<{ project: ProjectDetail | null; error: string | null }>({ project: null, error: null })
  const [tasks, setTasks] = useState<ProjectCollection<Task>>({ items: [], loading: true, error: null })
  const [documents, setDocuments] = useState<ProjectCollection<DocumentItem>>({ items: [], loading: true, error: null })
  const [attempt, setAttempt] = useState(0)
  const revision = useTaskListRevision()
  const tracked = useRef(false)
  const accessVersion = useRef(0)
  const completedCreation = useRef<string | null>(null)
  const isDesktop = useIsDesktop()
  const searchParams = useSearchParams()
  const view = searchParams.get("view")
  // The list may survive navigation while the create screen emits its mutation event.
  const creationKey = useTaskCreationKey(searchParams.get("created"))
  const desktopWork = !requireCollections && isDesktop && !["overview", "documents", "outputs"].includes(view ?? "")
  const collectionsEnabled = metadata.project !== null && !desktopWork
  useEffect(() => {
    const refresh = () => setAttempt((n) => n + 1)
    window.addEventListener(PROJECTS_CHANGED_EVENT, refresh)
    return () => window.removeEventListener(PROJECTS_CHANGED_EVENT, refresh)
  }, [])
  useEffect(() => {
    let active = true
    void fetchProject(projectId, owner).then(project => {
      if (!active) return
      if (project.id !== projectId) throw new Error("Project mismatch")
      setMetadata({ project, error: null })
      if (!tracked.current) { tracked.current = true; trackProjectRevisited(projectId) }
    }).catch((error: unknown) => {
      if (!active) return
      const denied = error instanceof ApiException && (error.status === 403 || error.status === 404)
      if (denied) {
        accessVersion.current += 1
        setTasks({ items: [], loading: true, error: null })
        setDocuments({ items: [], loading: true, error: null })
      }
      setMetadata(previous => ({ project: denied ? null : previous.project, error: projectLoadErrorMessage(error) }))
    })
    return () => { active = false }
  }, [owner, projectId, revision, attempt, creationKey])
  useEffect(() => {
    if (!collectionsEnabled) return
    let active = true
    const version = accessVersion.current
    void collectProjectItems<Task>(async cursor => {
      const page = await fetchProjectTasks(projectId, { limit: 100, cursor }, owner)
      if (page.project.id !== projectId) throw new Error("Project mismatch")
      return { items: page.tasks, next_cursor: page.next_cursor }
    }, () => active && accessVersion.current === version, setTasks, async items => {
      if (!creationKey || !/^[1-9][0-9]{0,18}$/.test(creationKey) || BigInt(creationKey) > BigInt("9223372036854775807") || completedCreation.current === creationKey) return items
      if (items.some(task => task.id === creationKey)) { completedCreation.current = creationKey; return items }
      const created = await fetchTask(creationKey, owner)
      if (!active || accessVersion.current !== version) return items
      if (created.id !== creationKey || created.project_id !== projectId) throw new Error("Created Task mismatch")
      completedCreation.current = creationKey
      return [created, ...items]
    })
    return () => { active = false }
  }, [owner, projectId, revision, attempt, collectionsEnabled, creationKey])
  useEffect(() => {
    if (!collectionsEnabled) return
    let active = true
    const version = accessVersion.current
    void collectProjectItems<DocumentItem>(async cursor => {
      const page = await fetchDocumentPage({ project_id: projectId, document_kind: "knowledge", closed: "exclude", limit: 50, cursor }, owner)
      return { items: page.documents.filter(item => item.project?.id === projectId), next_cursor: page.next_cursor }
    }, () => active && accessVersion.current === version, setDocuments)
    return () => { active = false }
  }, [owner, projectId, attempt, collectionsEnabled])
  const retry = () => { setMetadata((previous) => ({ ...previous, error: null })); setAttempt((n) => n + 1) }
  async function saveProject(patch: Parameters<typeof updateProject>[1]) {
    const project = await updateProject(projectId, patch, owner)
    if (project.id !== projectId) throw new Error("Project mismatch")
    setMetadata({ project, error: null })
  }
  if (metadata.error && !metadata.project) return <div><ProjectLoadError message={metadata.error} /><div className="px-4 text-center"><button className={PROJECT_CONTROL} onClick={retry}>再取得する</button></div></div>
  if (!metadata.project) return <div role="status" aria-label="プロジェクト情報を読み込み中" className="mx-auto max-w-[1120px] space-y-4 p-4"><p className="text-sm text-text-muted">プロジェクトを読み込み中…</p><div aria-hidden className="h-24 animate-pulse rounded-lg bg-card" /><div aria-hidden className="h-40 animate-pulse rounded-lg bg-card" /></div>
  return <Context.Provider value={{ projectId, owner, collectionsEnabled, ...metadata, tasks, documents, retry, saveProject }}>{children}</Context.Provider>
}

export function ProjectCollectionNotice({ collection, kind }: { collection: ProjectCollection<unknown>; kind: "tasks" | "documents" }) {
  const { retry } = useProjectDetail()
  if (collection.error === "access") return <div role="alert" className="space-y-3 text-sm text-text-secondary">
    <p>{kind === "documents" ? "このプロジェクトのドキュメントを表示する権限がないか、プロジェクトが削除されています。ドキュメント一覧はプロジェクトのオーナーのみ表示できます。" : "このプロジェクトのタスクを表示できません。アクセス権を確認してください。"}</p>
    <Link className={PROJECT_CONTROL} href="/projects?view=list">プロジェクト一覧へ戻る</Link>
  </div>
  if (collection.error === "created") return <div role="alert" className="space-y-3 text-sm text-text-secondary"><p>追加したタスクをまだ一覧に表示できません。取得済みのタスクは残しています。</p><button className={PROJECT_CONTROL} onClick={retry}>追加したタスクを再取得</button></div>
  if (collection.error) return <div role="alert" className="space-y-3 text-sm text-text-secondary"><p>一覧を取得できません。通信状態を確認して、もう一度お試しください。</p><button className={PROJECT_CONTROL} onClick={retry}>一覧を再取得</button></div>
  if (collection.loading) return <p role="status" className="text-sm text-text-muted">読み込み中…</p>
  return null
}
