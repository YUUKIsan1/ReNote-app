"use client"

import { ProtectionBadge } from "@/components/security/ProtectionBadge"

import { ArrowDown, ArrowUp, BookOpen, CalendarDays, CornerDownLeft, FileText, FolderKanban, House, ListTodo, LoaderCircle, NotebookTabs, Search, X } from "lucide-react"
import Link from "next/link"
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ComponentType } from "react"
import { isPostsEnabled } from "@/lib/launch-flags"
import { readFreshBrowserSessionUserId } from "@/lib/api/client"
import { searchWorkspace, type SearchHit } from "@/lib/api/search"
import { clearSearchHistory, readSearchHistory, updateSearchHistory } from "@/lib/home/search-history"
import { GlassHighlight, SelectionLens } from "@/components/glass/Glass"
import { SETTINGS_WORKSPACE_LINKS } from "@/lib/settings-navigation"

type SearchResult = {
  href: string
  id: string
  kind: "ページ" | SearchHit["type"]
  title: string
  detail?: string
  protected?: boolean
}

const NAVIGATION_RESULTS: (SearchResult & { keyword?: string })[] = [
  { href: "/dashboard", id: "nav-home", kind: "ページ", title: "ホーム", detail: "今日の判断" },
  { href: "/inbox", id: "nav-inbox", kind: "ページ", title: "通知", detail: "リマインドとアプリ内のお知らせ" },
  { href: "/tasks", id: "nav-tasks", keyword: "tasks", kind: "ページ", title: "タスク", detail: "タスク一覧" },
  { href: "/projects?view=list", id: "nav-projects", keyword: "projects", kind: "ページ", title: "プロジェクト", detail: "すべてのプロジェクト" },
  { href: "/documents", id: "nav-documents", keyword: "documents", kind: "ページ", title: "ドキュメント", detail: "ドキュメント一覧" },
  { href: "/memos", id: "nav-memos", keyword: "memos", kind: "ページ", title: "メモ", detail: "メモ一覧" },
  { href: "/calendar", id: "nav-calendar", keyword: "calendar 予定", kind: "ページ", title: "カレンダー" },
  { href: "/journal", id: "nav-journal", keyword: "journal", kind: "ページ", title: "ジャーナル" },
  { href: "/posts", id: "nav-posts", kind: "ページ", title: "投稿", detail: "公開タイムライン" },
  { href: "/templates", id: "nav-templates", keyword: "templates", kind: "ページ", title: "テンプレートギャラリー", detail: "無料のテンプレートを探す" },
  { href: "/people", id: "nav-people", kind: "ページ", title: "People", detail: "フォロー中・フォロワー" },
  { href: "/settings", id: "nav-settings", kind: "ページ", title: "設定", detail: "アカウント・連携" },
]

function resultLink(hit: SearchHit): SearchResult {
  const href = hit.type === "event" ? "/calendar?date=" + hit.date
    : hit.type === "journal" ? "/journal?date=" + hit.date
    : "/" + hit.type + "s/" + hit.id
  const snippet = hit.snippet === hit.title && hit.title.length < 20 ? "" : hit.snippet
  return {
    href, id: hit.type + "-" + hit.id, kind: hit.type,
    title: hit.title || categories[hit.type].label,
    detail: [hit.date, snippet].filter(Boolean).join(" · "),
    protected: hit.protected,
  }
}

function Highlight({ text, query }: { text: string; query: string }) {
  const pattern = new RegExp("(" + query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + ")", "giu")
  return text.split(pattern).map((part, index) => index % 2
    ? <mark key={index} className="rounded bg-brand-muted text-brand-light">{part}</mark>
    : part)
}

function includesQuery(query: string, ...values: Array<string | null | undefined>) {
  return values.some((value) => value?.toLocaleLowerCase().includes(query))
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
  "ページ": { label: "ページ", icon: House, tone: "bg-secondary text-text-secondary" },
  project: { label: "プロジェクト", icon: FolderKanban, tone: "bg-brand-muted text-brand" },
  task: { label: "タスク", icon: ListTodo, tone: "bg-secondary text-text-secondary" },
  memo: { label: "メモ", icon: NotebookTabs, tone: "bg-status-pending/10 text-status-pending" },
  document: { label: "ドキュメント", icon: FileText, tone: "bg-secondary text-text-primary" },
  event: { label: "予定", icon: CalendarDays, tone: "bg-brand-muted text-brand" },
  journal: { label: "ジャーナル", icon: BookOpen, tone: "bg-secondary text-text-secondary" },
}
type Kind = SearchResult["kind"]
const kinds = Object.keys(categories) as Kind[]
const shortcuts = [
  { kind: "project", href: "/projects?view=list" },
  { kind: "task", href: "/tasks" },
  { kind: "memo", href: "/memos" },
  { kind: "document", href: "/documents" },
  { kind: "event", href: "/calendar" },
  { kind: "journal", href: "/journal" },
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
  const [owner, setOwner] = useState<string | null>()
  const [history, setHistory] = useState<string[]>([])
  const opening = useRef(0)
  const normalizedQuery = query.trim()
  const navigationResults = useMemo(() => normalizedQuery ? searchNavigation(normalizedQuery.toLowerCase()) : [], [normalizedQuery])
  const allResults = useMemo(() => [...navigationResults, ...results], [navigationResults, results])

  useEffect(() => {
    if (!normalizedQuery || !owner || [...normalizedQuery].length > 100) return

    const controller = new AbortController()
    const { signal } = controller
    const timer = window.setTimeout(async () => {
      try {
        const data = await searchWorkspace(normalizedQuery, owner, signal)
        if (signal.aborted) return
        setResults(data.results.map(resultLink))
        setError(data.failed_types?.length ? "一部の検索結果を取得できませんでした" : null)
      } catch {
        if (!signal.aborted) setError("検索結果を取得できませんでした")
      } finally {
        if (!signal.aborted) setIsLoading(false)
      }
    }, 200)

    return () => {
      controller.abort()
      window.clearTimeout(timer)
    }
  }, [normalizedQuery, owner])

  const resetSearch = useCallback(() => {
    opening.current++
    setOwner(undefined)
    setHistory([])
    setQuery("")
    setResults([])
    setFilter(null)
    setIsLoading(false)
    setError(null)
  }, [])

  const openSearch = useCallback(() => {
    resetSearch()
    const current = opening.current
    readFreshBrowserSessionUserId().catch(() => null).then(id => {
      if (current !== opening.current || !dialogRef.current?.open) return
      setOwner(id)
      setHistory(id ? readSearchHistory(id) : [])
      if (!id) setIsLoading(false)
    })
    dialogRef.current?.showModal()
    fitSearchToViewport(dialogRef.current)
    inputRef.current?.focus()
  }, [resetSearch])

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
    if (normalizedQuery === next.trim()) return
    setFilter(null)
    setResults([])
    const tooLong = [...next.trim()].length > 100
    setError(tooLong ? "検索語は100文字以内で入力してください" : null)
    setIsLoading(Boolean(next.trim()) && !tooLong && owner !== null)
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
        onClose={event => {
          // Browsers queue close events. A shortcut may already have reopened this dialog.
          if (!event.currentTarget.open) resetSearch()
        }}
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
              className="action-secondary min-h-11 shrink-0"
              onClick={() => dialogRef.current?.close()}
            >
              閉じる
            </button>
          </div>
          {!normalizedQuery ? (
            <div className="overflow-y-auto px-3 py-5 sm:px-6 sm:py-6">
              {owner && history.length > 0 && (
                <section className="mb-4">
                  <div className="flex items-center justify-between">
                    <h2 className="pl-1 text-xs font-semibold text-text-secondary">最近の検索</h2>
                    <button type="button" className="action-danger min-h-11" onClick={() => {
                      clearSearchHistory(owner)
                      setHistory([])
                    }}>すべて削除</button>
                  </div>
                  {history.map(term => (
                    <div className="flex items-center" key={term}>
                      <button type="button" className="min-h-11 min-w-0 flex-1 truncate rounded-lg px-2 text-left text-sm hover:bg-hover"
                        onClick={() => { changeQuery(term); inputRef.current?.focus() }}>{term}</button>
                      <button type="button" className="action-icon-danger min-h-11 min-w-11"
                        aria-label={term + "を履歴から削除"} onClick={() => setHistory(updateSearchHistory(owner, term, true))}>
                        <X aria-hidden className="size-4" />
                      </button>
                    </div>
                  ))}
                </section>
              )}
              <h2 className="mb-3 pl-1 text-xs font-semibold text-text-secondary">一覧を開く</h2>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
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
              <div className="shrink-0 overflow-x-auto px-3 pb-1 pt-3 sm:px-5">
                <div data-glass-host="" role="group" aria-label="検索結果の絞り込み" className="glass-track relative isolate flex w-max p-1">
                  <SelectionLens value={filter ?? "すべて"} />
                  {[null, ...kinds].map(kind => (
                    <button
                      type="button"
                      key={kind ?? "all"}
                      aria-pressed={filter === kind}
                      onClick={() => setFilter(kind)}
                      className="relative h-11 min-w-11 rounded-full px-1.5 text-xs font-medium text-text-secondary hover:text-text-primary aria-pressed:text-brand-light sm:px-3 sm:text-sm"
                    >
                      {filter === kind && <GlassHighlight />}
                      <span className="relative">{kind ? categories[kind].label : "すべて"}</span>
                    </button>
                  ))}
                </div>
              </div>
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
                          onClick={() => {
                            if (owner) updateSearchHistory(owner, normalizedQuery)
                            dialogRef.current?.close()
                          }}
                        >
                          <span className={`grid h-9 w-9 shrink-0 place-items-center rounded-xl ${tone}`}>
                            <Icon aria-hidden className="h-[18px] w-[18px]" />
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="line-clamp-2 break-words text-sm font-semibold"><Highlight text={item.title} query={normalizedQuery} /></span>
                            {item.protected ? <ProtectionBadge /> : item.detail && <span className="mt-0.5 line-clamp-3 break-words text-xs text-text-secondary"><Highlight text={item.detail} query={normalizedQuery} /></span>}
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
