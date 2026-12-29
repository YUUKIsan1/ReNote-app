"use client"

import Link from "next/link"
import { useEffect, useState } from "react"
import { ArrowUpRight, Clock3, Copy, LayoutTemplate, Search, TrendingUp, X } from "lucide-react"
import { LoadingRows } from "@/components/common/LoadingRows"
import { fetchTemplateGallery, type GalleryPage, type GallerySort, type GalleryTemplate } from "@/lib/api/project-templates"

export function TemplateGallery() {
  const [input, setInput] = useState("")
  const [query, setQuery] = useState("")
  const [sort, setSort] = useState<GallerySort>("newest")
  const [revision, setRevision] = useState(0)
  useEffect(() => {
    const timer = setTimeout(() => setQuery(input.trim()), 250)
    return () => clearTimeout(timer)
  }, [input])

  useEffect(() => {
    function refresh(event: Event) {
      if (event.type === "pageshow" && !(event as PageTransitionEvent).persisted) return
      if (document.visibilityState === "visible") setRevision(n => n + 1)
    }
    window.addEventListener("pageshow", refresh)
    document.addEventListener("visibilitychange", refresh)
    return () => {
      window.removeEventListener("pageshow", refresh)
      document.removeEventListener("visibilitychange", refresh)
    }
  }, [])

  return (
    <div className="mx-auto w-full max-w-6xl px-4 pt-6 pb-[calc(10rem+env(safe-area-inset-bottom))] text-text-primary sm:px-6 sm:pt-10 lg:px-8">
      <header>
        <h1 className="text-xl font-semibold tracking-tight sm:text-3xl">テンプレートギャラリー</h1>
        <p className="mt-2 text-sm leading-6 text-text-secondary">
          みんなが公開したテンプレートを無料で自分のプロジェクトに複製できます。
        </p>
      </header>
      <div className="mt-6 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="relative w-full max-w-lg">
          <Search aria-hidden size={18} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-text-muted" />
          <input aria-label="テンプレートを検索" type="search" value={input} maxLength={100}
            onChange={event => setInput(event.target.value)} placeholder="名前・タグ・作成者で検索"
            className="min-h-12 w-full rounded-xl border border-border-default bg-card pr-11 pl-10 text-base text-text-primary outline-none placeholder:text-sm placeholder:text-text-muted focus:border-brand focus:ring-2 focus:ring-brand/20 [&::-webkit-search-cancel-button]:hidden" />
          {input && <button type="button" aria-label="検索をクリア" onClick={() => { setInput(""); setQuery("") }}
            className="absolute top-1/2 right-0 grid size-11 -translate-y-1/2 place-items-center rounded-lg text-text-secondary hover:text-brand focus-visible:outline-brand">
            <X aria-hidden size={18} />
          </button>}
        </div>
        <div role="group" aria-label="並び順" className="grid shrink-0 grid-cols-2 rounded-xl border border-border-default bg-secondary p-1">
          {([["newest", "新着順", Clock3], ["popular", "人気順", TrendingUp]] as const).map(([value, label, Icon]) => (
            <button type="button" key={value} aria-pressed={sort === value} onClick={() => setSort(value)}
              className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg px-4 text-sm font-semibold text-text-secondary hover:bg-hover focus-visible:outline-brand aria-pressed:bg-brand-muted aria-pressed:text-brand-light">
              <Icon aria-hidden size={16} />{label}
            </button>
          ))}
        </div>
      </div>
      <section className="mt-6" aria-label="公開テンプレート">
        <GalleryResults key={JSON.stringify([query, sort, revision])} sort={sort} query={query} />
      </section>
    </div>
  )
}

function GalleryResults({ sort, query }: { sort: GallerySort; query: string }) {
  const [page, setPage] = useState<GalleryPage>()
  const [request, setRequest] = useState<{cursor: string | null} | null>({ cursor: null })
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    if (!request) return
    const controller = new AbortController()
    void fetchTemplateGallery(sort, query, request.cursor, controller.signal).then(result => {
      if (controller.signal.aborted) return
      setPage(previous => {
        const items = new Map(previous?.templates.map(item => [item.public_slug, item]))
        for (const item of result.templates) items.set(item.public_slug, item)
        return { templates: [...items.values()], next_cursor: result.next_cursor }
      })
      setRequest(null)
    }).catch(() => {
      if (!controller.signal.aborted) {
        setFailed(true)
        setRequest(null)
      }
    })
    return () => controller.abort()
  }, [request, sort, query])

  if (!page && request) return <LoadingRows label="テンプレートを読み込み中…" />
  if (page?.templates.length === 0) return (
    <div role="status" className="rounded-2xl border border-dashed border-border-default px-5 py-12 text-center">
      <LayoutTemplate aria-hidden className="mx-auto mb-4 text-brand" size={28} />
      <h2 className="font-semibold">{query ? "テンプレートが見つかりません" : "まだ全体公開されたテンプレートはありません"}</h2>
      <p className="mx-auto mt-2 max-w-md text-sm leading-6 text-text-secondary">
        {query ? "別のキーワードで探してみてください。" : "プロジェクトの「設定」から「テンプレートとして公開」を開き、「全体公開」を選ぶとここに掲載されます。"}
      </p>
      {!query && <Link href="/projects?view=list" className="action-secondary mt-5 min-h-11">プロジェクトを開く</Link>}
    </div>
  )

  return <>
    {page && <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
      {page.templates.map(item => <li className="min-w-0" key={item.public_slug}><GalleryCard item={item} /></li>)}
    </ul>}
    {failed && <p role="alert" className="mt-6 text-center text-sm text-status-failed">テンプレートを読み込めませんでした。</p>}
    {(failed || page?.next_cursor) && <div className="mt-5 text-center">
      <button type="button" disabled={!!request} className="action-secondary min-h-11" onClick={() => {
        setFailed(false)
        setRequest({ cursor: page?.next_cursor ?? null })
      }}>{request ? "読み込み中…" : failed ? "再試行" : "もっと見る"}</button>
    </div>}
  </>
}

function GalleryCard({ item }: { item: GalleryTemplate }) {
  return (
    <Link href={`/t/${item.public_slug}?from=gallery`} prefetch={false}
      className="group flex h-full min-h-48 flex-col rounded-2xl border border-border-default bg-card p-5 [overflow-wrap:anywhere] transition-colors hover:border-brand/50 hover:bg-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand">
      <div className="flex items-center justify-between gap-3">
        <span className="inline-flex min-w-0 items-center gap-2 text-xs font-medium text-brand">
          <LayoutTemplate size={18} className="shrink-0" aria-hidden />
          <span className="truncate">{item.category || "プロジェクト"}</span>
        </span>
        <ArrowUpRight size={18} aria-hidden className="shrink-0 text-text-muted group-hover:text-brand" />
      </div>
      <h2 className="mt-4 line-clamp-2 text-lg font-semibold leading-snug">{item.title}</h2>
      {item.description && <p className="mt-2 line-clamp-3 text-sm leading-6 text-text-secondary">{item.description}</p>}
      {item.tags.length > 0 && <p className="mt-3 line-clamp-2 text-xs leading-5 text-text-secondary">{item.tags.map(tag => "#" + tag).join("　")}</p>}
      <div className="mt-auto pt-5">
        <div className="flex items-center justify-between gap-3 border-t border-border-default pt-3 text-xs text-text-secondary">
          <span className="truncate">{item.author.display_name || "@" + item.author.username}</span>
          <span className="inline-flex shrink-0 items-center gap-1 tabular-nums"><Copy aria-hidden size={14} />{item.clone_count.toLocaleString("ja-JP")} 回複製</span>
        </div>
      </div>
    </Link>
  )
}
