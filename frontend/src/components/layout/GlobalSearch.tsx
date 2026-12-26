"use client"

import { ProtectionBadge } from "@/components/security/ProtectionBadge"

import { ArrowDown, ArrowUp, CornerDownLeft, FileText, FolderKanban, House, ListTodo, LoaderCircle, NotebookTabs, Search, X } from "lucide-react"
import Link from "next/link"
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ComponentType } from "react"
import { isPostsEnabled } from "@/lib/launch-flags"
import { fetchDocuments } from "@/lib/api/documents"
import { fetchMemos } from "@/lib/api/memos"
import { fetchProjects } from "@/lib/api/projects"
import { fetchTasks } from "@/lib/api/tasks"
import { GlassHighlight, SelectionLens } from "@/components/glass/Glass"
import { SETTINGS_WORKSPACE_LINKS } from "@/lib/settings-navigation"

type SearchResult = {
  href: string
  id: string
  kind: "ページ" | "プロジェクト" | "Task" | "メモ" | "Document"
  title: string
  detail?: string
  protected?: boolean
}

const MAX_RESULTS_PER_KIND = 4
const WORKSPACE_CACHE_TTL_MS = 30_000
const NAVIGATION_RESULTS: (SearchResult & { keyword?: string })[] = [
  { href: "/dashboard", id: "nav-home", kind: "ページ", title: "ホーム", detail: "今日の判断" },
  { href: "/inbox", id: "nav-inbox", kind: "ページ", title: "通知", detail: "リマインドとアプリ内のお知らせ" },
  { href: "/tasks", id: "nav-tasks", keyword: "tasks", kind: "ページ", title: "タスク", detail: "タスク一覧" },
  { href: "/projects?view=list", id: "nav-projects", keyword: "projects", kind: "ページ", title: "プロジェクト", detail: "すべてのプロジェクト" },
  { href: "/documents", id: "nav-documents", keyword: "documents", kind: "ページ", title: "ドキュメント", detail: "ドキュメント一覧" },
  { href: "/memos", id: "nav-memos", keyword: "memos", kind: "ページ", title: "メモ", detail: "メモ一覧" },
  { href: "/posts", id: "nav-posts", kind: "ページ", title: "投稿", detail: "公開タイムライン" },
  { href: "/people", id: "nav-people", kind: "ページ", title: "People", detail: "フォロー中・フォロワー" },
  { href: "/settings", id: "nav-settings", kind: "ページ", title: "設定", detail: "アカウント・連携" },
]

type WorkspaceSearchData = {
  memos: Awaited<ReturnType<typeof fetchMemos>>
  projects: Awaited<ReturnType<typeof fetchProjects>>
  tasks: Awaited<ReturnType<typeof fetchTasks>>
  failedSourceCount: number
}

const workspaceSearchCache = new Map<string, { data: WorkspaceSearchData; expiresAt: number }>()
const workspaceSearchRequests = new Map<string, Promise<WorkspaceSearchData>>()

async function fetchWorkspaceSearchData(query: string): Promise<WorkspaceSearchData> {
  const cached = workspaceSearchCache.get(query)
  if (cached && cached.expiresAt > Date.now()) {
    return cached.data
  }

  if (!workspaceSearchRequests.has(query)) {
    const request = Promise.allSettled([
      fetchProjects({ q: query, limit: MAX_RESULTS_PER_KIND }),
      fetchTasks({ q: query, limit: MAX_RESULTS_PER_KIND }),
      fetchMemos({ q: query, limit: MAX_RESULTS_PER_KIND }),
    ])
      .then(([projectsResult, tasksResult, memosResult]) => {
        const failedSourceCount = [projectsResult, tasksResult, memosResult].filter(
          (result) => result.status === "rejected",
        ).length
        const data: WorkspaceSearchData = {
          projects: projectsResult.status === "fulfilled" ? projectsResult.value : [],
          tasks: tasksResult.status === "fulfilled" ? tasksResult.value : [],
          memos: memosResult.status === "fulfilled" ? memosResult.value : [],
          failedSourceCount,
        }

        if (failedSourceCount === 0) {
          workspaceSearchCache.set(query, { data, expiresAt: Date.now() + WORKSPACE_CACHE_TTL_MS })
        }

        return data
      })
      .finally(() => {
        workspaceSearchRequests.delete(query)
      })
    workspaceSearchRequests.set(query, request)
  }

  return workspaceSearchRequests.get(query)!
}

function includesQuery(query: string, ...values: Array<string | null | undefined>) {
  return values.some((value) => value?.toLocaleLowerCase().includes(query))
}

function limitResults<T>(items: T[]) {
  return items.slice(0, MAX_RESULTS_PER_KIND)
}

function searchNavigation(query: string): SearchResult[] {
  return [
    ...NAVIGATION_RESULTS.filter((item) => (isPostsEnabled() || item.id !== "nav-posts") && includesQuery(query, item.title, item.detail, item.keyword)),
    ...SETTINGS_WORKSPACE_LINKS.filter((item) => includesQuery(query, item.label, item.description, ...item.keywords)).map((item) => ({
      href: item.href,
      id: item.id,
      kind: "ページ" as const,
      title: item.label,
      detail: item.description,
    })),
  ]
}

const categories = {
  "ページ": { label: "ページ", icon: House, tone: "bg-white/5 text-text-secondary" },
  "プロジェクト": { label: "プロジェクト", icon: FolderKanban, tone: "bg-brand-muted text-brand" },
  Task: { label: "タスク", icon: ListTodo, tone: "bg-sky-400/10 text-sky-200" },
  "メモ": { label: "メモ", icon: NotebookTabs, tone: "bg-status-pending/10 text-status-pending" },
  Document: { label: "ドキュメント", icon: FileText, tone: "bg-violet-400/10 text-violet-200" },
}
type Kind = SearchResult["kind"]
const kinds = Object.keys(categories) as Kind[]
const shortcuts = [
  { kind: "プロジェクト", href: "/projects?view=list" },
  { kind: "Task", href: "/tasks" },
  { kind: "メモ", href: "/memos" },
  { kind: "Document", href: "/documents" },
] as const

// iOS keeps the layout viewport full-height when the software keyboard opens.
function fitSearchToViewport(dialog: HTMLDialogElement | null) {
  if (dialog?.open && window.visualViewport) {
    dialog.style.setProperty("--search-viewport", `${window.visualViewport.height}px`)
  }
}

export function GlobalSearch({ compact = false, trigger: Trigger }: {
  compact?: boolean
  trigger?: ComponentType<{ openSearch: () => void }>
}) {
  const hasCustomTrigger = Boolean(Trigger)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const dialogRef = useRef<HTMLDialogElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const [filter, setFilter] = useState<Kind | null>(null)
  const [query, setQuery] = useState("")
  const [isLoading, setIsLoading] = useState(false)
  const [results, setResults] = useState<SearchResult[]>([])
  const [error, setError] = useState<string | null>(null)
  const normalizedQuery = query.trim().toLocaleLowerCase()
  const navigationResults = useMemo(() => normalizedQuery ? searchNavigation(normalizedQuery) : [], [normalizedQuery])
  const allResults = useMemo(() => [...navigationResults, ...results], [navigationResults, results])

  useEffect(() => {
    if (!normalizedQuery) return

    let active = true
    const timer = window.setTimeout(() => {
      Promise.allSettled([
        fetchWorkspaceSearchData(normalizedQuery),
        fetchDocuments({ q: normalizedQuery, limit: MAX_RESULTS_PER_KIND }),
      ])
        .then(([workspaceResult, documentsResult]) => {
          if (!active) return

          const workspace = workspaceResult.status === "fulfilled"
            ? workspaceResult.value
            : { projects: [], tasks: [], memos: [], failedSourceCount: 3 }
          const documents = documentsResult.status === "fulfilled" ? documentsResult.value : []
          const failedSourceCount = workspace.failedSourceCount + (documentsResult.status === "rejected" ? 1 : 0)

          const nextResults: SearchResult[] = [
            ...limitResults(
              workspace.projects
                .filter((project) => includesQuery(normalizedQuery, project.name, project.description, project.outcome))
                .map((project) => ({
                  href: `/projects/${project.id}`,
                  id: `project-${project.id}`,
                  kind: "プロジェクト" as const,
                  title: project.name,
                  detail: project.description || project.outcome || undefined,
                })),
            ),
            ...limitResults(
              workspace.tasks
                .filter((task) => includesQuery(normalizedQuery, task.title, task.project_name, task.source_memo?.memo_text))
                .map((task) => ({
                  href: `/tasks/${task.id}`,
                  id: `task-${task.id}`,
                  kind: "Task" as const,
                  title: task.title,
                  detail: task.project_name ?? task.source_memo?.memo_text,
                })),
            ),
            ...limitResults(
              workspace.memos
                .filter((memo) => includesQuery(normalizedQuery, memo.memo_text, memo.protection_enabled ? undefined : memo.project_name))
                .map((memo) => ({
                  href: `/memos/${memo.id}`,
                  id: `memo-${memo.id}`,
                  kind: "メモ" as const,
                  title: memo.memo_text,
                  protected: memo.protection_enabled,
                  detail: memo.project_name ?? undefined,
                })),
            ),
            ...limitResults(
              documents.map((document) => ({
                href: `/documents/${document.id}`,
                id: `document-${document.id}`,
                kind: "Document" as const,
                title: document.title,
                protected: document.protection_enabled,
                detail: document.excerpt || document.project?.name || undefined,
              })),
            ),
          ]

          setResults(nextResults)
          setError(failedSourceCount > 0 ? "一部の検索結果を取得できませんでした" : null)
        })
        .finally(() => {
          if (active) setIsLoading(false)
        })
    }, 250)

    return () => {
      active = false
      window.clearTimeout(timer)
    }
  }, [normalizedQuery])

  const openSearch = useCallback(() => {
    dialogRef.current?.showModal()
    fitSearchToViewport(dialogRef.current)
    inputRef.current?.focus()
  }, [])

  useEffect(() => {
    function shortcut(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || event.altKey || event.shiftKey ||
        !(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "k") return
      if (event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable="true"]')) return
      if ((!hasCustomTrigger && !triggerRef.current?.getClientRects().length) || document.querySelector('dialog[open], [aria-modal="true"]')) return
      event.preventDefault()
      openSearch()
    }
    const desktop = window.matchMedia("(min-width: 768px)")
    const closeOnLayoutChange = () => dialogRef.current?.close()
    const fit = () => fitSearchToViewport(dialogRef.current)
    window.visualViewport?.addEventListener("resize", fit)
    desktop.addEventListener("change", closeOnLayoutChange)
    window.addEventListener("keydown", shortcut)
    return () => {
      window.visualViewport?.removeEventListener("resize", fit)
      desktop.removeEventListener("change", closeOnLayoutChange)
      window.removeEventListener("keydown", shortcut)
    }
  }, [openSearch, hasCustomTrigger])

  const available = kinds.filter(kind => allResults.some(result => result.kind === kind))
  const visible = filter ? allResults.filter(result => result.kind === filter) : allResults

  function changeQuery(next: string) {
    setQuery(next)
    if (normalizedQuery === next.trim().toLocaleLowerCase()) return
    setFilter(null)
    setResults([])
    setError(null)
    setIsLoading(Boolean(next.trim()))
  }

  function navigateResults(event: ReactKeyboardEvent<HTMLDialogElement>) {
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 || event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return
    const target = event.target
    if (event.key === "Escape") {
      event.preventDefault()
      dialogRef.current?.close()
      return
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp" && event.key !== "Enter") return
    const links = Array.from(event.currentTarget.querySelectorAll("a"))
    if (event.key === "Enter") {
      if (target === inputRef.current && normalizedQuery && !isLoading) {
        event.preventDefault()
        links[0]?.click()
      }
      return
    }
    if (!links.length) return
    event.preventDefault()
    const index = links.findIndex(link => link === target)
    const next = event.key === "ArrowDown" ? index + 1 : index === -1 ? links.length - 1 : index - 1
    const destination = links[next] ?? inputRef.current
    destination?.focus()
  }

  return (
    <>
      {Trigger ? <Trigger openSearch={openSearch} /> : <button
        ref={triggerRef}
        type="button"
        aria-label="全体検索を開く"
        aria-haspopup="dialog"
        aria-keyshortcuts="Control+k Meta+k"
        className={compact
          ? "grid h-11 w-11 place-items-center rounded-full text-text-secondary hover:bg-hover focus-visible:ring-2 focus-visible:ring-brand"
          : "glass-track flex h-9 w-full max-w-2xl items-center gap-2 px-3 text-sm text-text-secondary transition-colors hover:text-brand-light focus-visible:ring-2 focus-visible:ring-brand"}
        onClick={openSearch}
      >
        <Search aria-hidden className={compact ? "h-5 w-5" : "h-4 w-4 shrink-0"} />
        {!compact && (
          <>
            <span className="truncate">全体検索</span>
            <kbd aria-hidden className="ml-auto rounded-md border border-white/10 px-1.5 py-0.5 font-sans text-xs">Ctrl / ⌘ K</kbd>
          </>
        )}
      </button>}

      <dialog
        ref={dialogRef}
        aria-label="全体検索"
        className="search-glass fixed mx-auto w-[calc(100%-1.5rem)] max-w-[38rem] overflow-hidden p-0 text-text-primary"
        onKeyDown={navigateResults}
        onClose={() => changeQuery("")}
        onClick={event => {
          if (event.target === event.currentTarget) event.currentTarget.close()
        }}
      >
        <div className="search-glass-body flex min-h-0 flex-col">
          <div className="flex shrink-0 items-center gap-2 border-b border-white/10 has-[input:focus-visible]:border-brand/60 py-2 pl-4 pr-2 sm:gap-3 sm:py-3 sm:pl-6 sm:pr-4">
            <Search aria-hidden className="h-5 w-5 shrink-0 text-brand" />
            <input
              ref={inputRef}
              aria-label="全体検索"
              type="search"
              autoComplete="off"
              placeholder="ワークスペースを検索"
              className="h-11 min-w-0 flex-1 bg-transparent text-base text-text-primary caret-brand placeholder:text-text-secondary [&::-webkit-search-cancel-button]:hidden"
              value={query}
              onChange={event => changeQuery(event.target.value)}
            />
            {query && (
              <button
                aria-label="検索語を消去"
                className="grid h-11 w-11 shrink-0 place-items-center rounded-full text-text-secondary hover:text-text-primary"
                type="button"
                onClick={() => { changeQuery(""); inputRef.current?.focus() }}
              >
                <X className="h-5 w-5 rounded-full bg-white/10 p-0.5" aria-hidden />
              </button>
            )}
            <button
              aria-label="検索を閉じる"
              type="button"
              className="action-secondary shrink-0 action-compact"
              onClick={() => dialogRef.current?.close()}
            >
              閉じる
            </button>
          </div>
          {!normalizedQuery ? (
            <div className="overflow-y-auto px-3 py-5 sm:px-6 sm:py-6">
              <h2 className="mb-3 pl-1 text-xs font-semibold text-text-secondary">一覧を開く</h2>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                {shortcuts.map(({ kind, href }) => {
                  const { label, icon: Icon, tone } = categories[kind]
                  return (
                    <Link
                      key={kind}
                      href={href}
                      prefetch={false}
                      onClick={() => dialogRef.current?.close()}
                      className="flex min-h-16 items-center gap-2 max-[370px]:flex-col max-[370px]:justify-center max-[370px]:py-2 rounded-2xl border border-white/10 bg-white/[0.035] px-2 text-sm font-medium transition-colors hover:bg-white/[0.08] focus-visible:bg-brand-muted sm:min-h-24 sm:flex-col sm:justify-center"
                    >
                      <span className={`grid h-9 w-9 shrink-0 place-items-center rounded-xl ${tone}`}><Icon aria-hidden className="h-5 w-5" /></span>
                      {label}
                    </Link>
                  )
                })}
              </div>
            </div>
          ) : isLoading ? (
            <p role="status" className="flex items-center justify-center gap-2 py-10 text-sm text-text-secondary">
              <LoaderCircle aria-hidden className="h-4 w-4 animate-spin text-brand" />検索中…
            </p>
          ) : (
            <>
              {available.length > 1 && (
                <div className="shrink-0 overflow-x-auto px-3 pb-1 pt-3 sm:px-5">
                  <div data-glass-host="" role="group" aria-label="検索結果の絞り込み" className="glass-track relative isolate flex w-max p-1">
                    <SelectionLens value={filter ?? "すべて"} />
                    {[null, ...available].map(kind => (
                      <button
                        type="button"
                        key={kind ?? "all"}
                        aria-pressed={filter === kind}
                        onClick={() => setFilter(kind)}
                        className="relative h-11 min-w-11 rounded-full px-1.5 text-xs font-medium text-text-secondary hover:text-text-primary aria-pressed:text-brand-light sm:px-3 sm:text-sm md:h-8"
                      >
                        {filter === kind && <GlassHighlight />}
                        <span className="relative">{kind ? categories[kind].label : "すべて"}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
              <div key={filter} className="min-h-0 overflow-y-auto overscroll-contain p-2 sm:px-4 sm:py-3">
                {error && <p className="px-3 py-2 text-xs text-status-failed" role="alert">{error}</p>}
                <p role="status" className="sr-only">検索結果 {visible.length} 件</p>
                {!visible.length && !error && (
                  <p className="break-words px-4 py-9 text-center text-sm text-text-secondary">「{query.trim()}」に一致する結果はありません</p>
                )}
                {available.map(kind => {
                  if (filter && filter !== kind) return null
                  const { label, icon: Icon, tone } = categories[kind]
                  const items = visible.filter(item => item.kind === kind)
                  return (
                    <section key={kind} className="pb-1">
                      <h2 className="flex items-center gap-2 px-3 py-2 text-xs font-semibold text-text-secondary">
                        {label}<span className="text-text-muted">{items.length}</span>
                      </h2>
                      {items.map(item => (
                        <Link
                          key={item.id}
                          href={item.href}
                          prefetch={false}
                          className="group flex min-h-12 items-center gap-3 rounded-2xl px-3 py-2 hover:bg-white/5 focus-visible:bg-brand-muted focus-visible:outline-brand"
                          onClick={() => dialogRef.current?.close()}
                        >
                          <span className={`grid h-9 w-9 shrink-0 place-items-center rounded-xl ${tone}`}>
                            <Icon aria-hidden className="h-[18px] w-[18px]" />
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-sm font-semibold">{item.title}</span>
                            {item.protected ? <ProtectionBadge /> : item.detail && <span className="mt-0.5 block truncate text-xs text-text-secondary">{item.detail}</span>}
                          </span>
                          <CornerDownLeft aria-hidden className="hidden h-4 w-4 text-brand group-hover:block group-focus-visible:block" />
                        </Link>
                      ))}
                    </section>
                  )
                })}
              </div>
            </>
          )}
          <div aria-hidden className="hidden shrink-0 items-center gap-4 border-t border-white/10 px-6 py-3 text-xs text-text-secondary md:flex">
            <span className="inline-flex items-center gap-1"><ArrowUp className="h-3.5 w-3.5" /><ArrowDown className="h-3.5 w-3.5" />移動</span>
            <span className="inline-flex items-center gap-1"><CornerDownLeft className="h-3.5 w-3.5" />開く</span>
            <span className="ml-auto">Esc で閉じる</span>
          </div>
        </div>
      </dialog>
    </>
  )
}
