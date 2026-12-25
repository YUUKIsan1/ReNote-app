"use client"

/* User-provided image URLs can be hosted on any HTTPS domain, so Next Image cannot use a fixed remote allowlist here. */
/* eslint-disable @next/next/no-img-element */

import { RetryLabel } from "@/components/common/ActionFeedback"
import Link from "next/link"
import { ChevronRight, FileText, MoreHorizontal, NotebookPen, Pencil } from "lucide-react"
import { useCallback, useEffect, useMemo, useState } from "react"
import { fetchDocuments } from "@/lib/api/documents"
import { fetchFocusState } from "@/lib/api/focus"
import { fetchJournalEntries, type JournalEntry } from "@/lib/api/journal-entries"
import { fetchMeProfile } from "@/lib/api/me"
import { isPostsEnabled } from "@/lib/launch-flags"
import {
  buildMeActivities,
  currentMonthRange,
  formatFocusDuration,
  isTokyoDateInRange,
  sumHeatmapSeconds,
  tokyoDateOffset,
  uniqueJournalDays,
  type MeActivity,
} from "@/lib/me/overview"
import type { MeUser } from "@/types/me"
import type { DocumentItem } from "@/types/document"

type AsyncLoadState = "loading" | "ready" | "error"

export function MePageClient() {
  const postsEnabled = isPostsEnabled()
  const month = useMemo(() => currentMonthRange(), [])
  const journalFrom = useMemo(() => tokyoDateOffset(-90), [])
  const [user, setUser] = useState<MeUser | null>(null)
  const [focusSeconds, setFocusSeconds] = useState(0)
  const [journalEntries, setJournalEntries] = useState<JournalEntry[]>([])
  const [documents, setDocuments] = useState<DocumentItem[]>([])
  const [focusLoadState, setFocusLoadState] = useState<AsyncLoadState>("loading")
  const [journalLoadState, setJournalLoadState] = useState<AsyncLoadState>("loading")
  const [documentsLoadState, setDocumentsLoadState] = useState<AsyncLoadState>("loading")
  const [loadError, setLoadError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [activityOpen, setActivityOpen] = useState(false)

  const loadFocus = useCallback(async () => {
    setFocusLoadState("loading")
    try {
      const focus = await fetchFocusState(undefined, { includeSummary: true })
      setFocusSeconds(sumHeatmapSeconds(focus.summary?.heatmap ?? [], month.from, month.to))
      setFocusLoadState("ready")
    } catch (reason) {
      console.warn("[me] failed to load focus summary", reason)
      setFocusLoadState("error")
    }
  }, [month.from, month.to])

  const loadJournal = useCallback(async () => {
    setJournalLoadState("loading")
    try {
      const entries = await fetchJournalEntries({ from: journalFrom, to: month.to })
      setJournalEntries(entries)
      setJournalLoadState("ready")
    } catch (reason) {
      console.warn("[me] failed to load journal entries", reason)
      setJournalLoadState("error")
    }
  }, [journalFrom, month.to])

  const loadDocuments = useCallback(async () => {
    if (!postsEnabled) return
    setDocumentsLoadState("loading")
    try {
      const posts = await fetchDocuments({ document_kind: "post" })
      setDocuments(posts)
      setDocumentsLoadState("ready")
    } catch (reason) {
      console.warn("[me] failed to load posts", reason)
      setDocumentsLoadState("error")
    }
  }, [postsEnabled])

  useEffect(() => {
    let active = true

    fetchMeProfile()
      .then((nextUser) => {
        if (!active) return
        setUser(nextUser)
        setLoadError(null)
      })
      .catch((reason: unknown) => {
        if (!active) return
        console.error("[me] failed to load profile", reason)
        setUser(null)
        setLoadError(reason instanceof Error ? reason.message : "読み込みに失敗しました")
      })
      .finally(() => {
        if (active) setLoading(false)
      })

    fetchFocusState(undefined, { includeSummary: true })
      .then((focus) => {
        if (!active) return
        setFocusSeconds(sumHeatmapSeconds(focus.summary?.heatmap ?? [], month.from, month.to))
        setFocusLoadState("ready")
      })
      .catch((reason: unknown) => {
        console.warn("[me] failed to load focus summary", reason)
        if (active) setFocusLoadState("error")
      })

    fetchJournalEntries({ from: journalFrom, to: month.to })
      .then((entries) => {
        if (!active) return
        setJournalEntries(entries)
        setJournalLoadState("ready")
      })
      .catch((reason: unknown) => {
        console.warn("[me] failed to load journal entries", reason)
        if (active) setJournalLoadState("error")
      })

    if (postsEnabled) {
      fetchDocuments({ document_kind: "post" })
        .then((posts) => {
          if (!active) return
          setDocuments(posts)
          setDocumentsLoadState("ready")
        })
        .catch((reason: unknown) => {
          console.warn("[me] failed to load posts", reason)
          if (active) setDocumentsLoadState("error")
        })
    }

    return () => {
      active = false
    }
  }, [journalFrom, month.from, month.to, postsEnabled])

  if (loading) {
    return (
      <main className="mx-auto w-full max-w-xl px-5 py-6 sm:py-8">
        <div className="h-8 w-40 animate-pulse rounded-md bg-card" />
        <div className="mt-6 flex items-start gap-4">
          <div className="h-14 w-14 animate-pulse rounded-full bg-card" />
          <div className="min-w-0 flex-1 space-y-2">
            <div className="h-5 w-32 animate-pulse rounded-md bg-card" />
            <div className="h-4 w-48 animate-pulse rounded-md bg-card" />
          </div>
        </div>
        <div className="mt-8 h-24 animate-pulse rounded-2xl border border-border-default bg-card" />
      </main>
    )
  }

  if (!user) {
    return (
      <main className="mx-auto w-full max-w-xl px-5 py-8">
        <p className="text-sm text-status-failed">{loadError ?? "プロフィールを読み込めませんでした"}</p>
      </main>
    )
  }

  const username = user.username ?? "user"
  const activities = buildMeActivities(postsEnabled ? documents : [], journalEntries)
  const journalDays = uniqueJournalDays(journalEntries, month.from, month.to)
  const publishedPosts = documents.filter((document) => document.publication_status === "published")
  const publishedCount = publishedPosts.length
  const draftCount = documents.length - publishedCount
  const publishedPreview = publishedPosts.slice(0, 3)
  const monthPublished = documents.filter((document) => {
    if (document.publication_status !== "published" || !document.published_at) return false
    return isTokyoDateInRange(document.published_at, month.from, month.to)
  }).length
  const activityLoadState: AsyncLoadState =
    journalLoadState === "loading" || (postsEnabled && documentsLoadState === "loading")
      ? "loading"
      : journalLoadState === "error" || (postsEnabled && documentsLoadState === "error")
        ? "error"
        : "ready"
  const handleLine = [`@${username}`, user.pilot_statement.trim() || user.bio.trim()].filter(Boolean).join(" · ")

  return (
    <main className="mx-auto w-full max-w-xl px-5 py-6 sm:py-8">
      <h1 className="text-[26px] font-bold tracking-tight text-text-primary">マイページ</h1>

      <section className="mt-6 flex items-start gap-4">
        {user.avatar_url ? (
          <img
            alt={`${user.display_name}のプロフィール画像`}
            className="h-14 w-14 shrink-0 rounded-full border border-border-default object-cover"
            referrerPolicy="no-referrer"
            src={user.avatar_url}
          />
        ) : (
          <span className="grid h-14 w-14 shrink-0 place-items-center rounded-full bg-sidebar-active text-base font-semibold text-brand-light">
            {user.initials}
          </span>
        )}
        <div className="min-w-0 flex-1">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="truncate text-lg font-bold text-text-primary">{user.display_name}</p>
              <p className="mt-1 truncate text-[13px] text-text-secondary">{handleLine}</p>
            </div>
            <Link
              className="action-secondary shrink-0 action-compact"
              href="/me/edit"
            >
              <Pencil aria-hidden className="h-3.5 w-3.5" />
              編集
            </Link>
          </div>
        </div>
      </section>

      <section className="mt-8">
        <h2 className="text-[13px] font-bold text-text-primary">今月の取り組み</h2>
        <div className={`mt-3 grid ${postsEnabled ? "grid-cols-3" : "grid-cols-2"} rounded-2xl border border-border-default bg-card`}>
          <MonthStat label="集中" loadState={focusLoadState} onRetry={() => void loadFocus()} value={formatFocusDuration(focusSeconds)} />
          <MonthStat label="記録" loadState={journalLoadState} onRetry={() => void loadJournal()} value={`${journalDays}日`} />
          {postsEnabled && <MonthStat label="投稿" loadState={documentsLoadState} onRetry={() => void loadDocuments()} value={`${monthPublished}本`} />}
        </div>
      </section>

      <section className="mt-8">
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-[13px] font-bold tracking-[0.04em] text-text-primary">ACTIVITY</h2>
          <div className="flex items-center gap-2">
            <span className="text-xs text-text-muted">{activityLoadState === "ready" ? `${activities.length}件` : "—"}</span>
            <button
              aria-expanded={activityOpen}
              aria-label="Activityを表示"
              className="grid h-9 w-9 place-items-center rounded-full border border-border-default bg-card text-text-secondary transition-colors hover:text-text-primary disabled:cursor-not-allowed disabled:opacity-50"
              disabled={activityLoadState !== "ready"}
              onClick={() => setActivityOpen((open) => !open)}
              type="button"
            >
              <MoreHorizontal aria-hidden className="h-4 w-4" />
            </button>
          </div>
        </div>

        {activityLoadState === "loading" ? (
          <div aria-label="Activityを読み込み中" className="mt-3 h-20 animate-pulse rounded-xl border border-border-default bg-card" role="status" />
        ) : activityLoadState === "error" ? (
          <div className="mt-3 rounded-xl border border-status-failed/30 bg-status-failed/10 px-4 py-4" role="alert">
            <p className="text-sm text-status-failed">Activityを読み込めませんでした</p>
            <button className="action-secondary mt-2" onClick={() => {
              void loadJournal()
              if (postsEnabled) void loadDocuments()
            }} type="button">
              <RetryLabel />
            </button>
          </div>
        ) : activityOpen ? (
          <ActivityList activities={activities} />
        ) : (
          <div className="mt-3 rounded-xl border border-border-default bg-card px-4 py-4">
            <p className="text-sm font-semibold text-text-primary">
              {activities.length > 0 ? `最近のActivityが${activities.length}件あります` : "最近のActivityはまだありません"}
            </p>
            {activities.length > 0 ? (
              <p className="mt-1 text-xs text-text-muted">右上の…を押して表示</p>
            ) : null}
          </div>
        )}
      </section>

      {postsEnabled && (
        <section className="mt-8">
          <h2 className="text-[13px] font-bold text-text-primary">自分の投稿</h2>
          <Link
            className="mt-3 flex items-center gap-3 rounded-xl border border-border-default bg-card px-4 py-4 transition-colors hover:bg-hover"
            href="/me/posts"
          >
            <span className="grid h-10 w-10 place-items-center rounded-lg bg-primary text-text-secondary">
              <FileText aria-hidden className="h-4 w-4" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-bold text-text-primary">投稿一覧</span>
              <span className="mt-1 block text-xs text-text-muted">
                {documentsLoadState === "loading"
                  ? "読み込み中…"
                  : documentsLoadState === "error"
                    ? "投稿数を取得できませんでした"
                    : `公開 ${publishedCount} · 下書き ${draftCount}`}
              </span>
            </span>
            <ChevronRight aria-hidden className="h-4 w-4 text-text-muted" />
          </Link>
          {documentsLoadState === "error" ? (
            <button className="action-secondary mt-3" onClick={() => void loadDocuments()} type="button">
              <RetryLabel />
            </button>
          ) : null}
          {documentsLoadState === "ready" && publishedPreview.length > 0 ? (
            <div className="mt-2 grid gap-2">
              {publishedPreview.map((document) => (
                <Link
                  className="rounded-xl border border-border-default bg-card px-4 py-3 transition-colors hover:bg-hover"
                  href={document.slug ? `/p/${document.slug}?from=me` : `/posts/${document.id}/edit`}
                  key={document.id}
                >
                  <span className="block text-sm font-semibold text-text-primary">{document.title || "無題の投稿"}</span>
                  {document.excerpt ? (
                    <span className="mt-1 block line-clamp-2 text-xs leading-5 text-text-secondary">{document.excerpt}</span>
                  ) : null}
                </Link>
              ))}
            </div>
          ) : null}
        </section>
      )}
    </main>
  )
}

function MonthStat({ label, loadState, onRetry, value }: { label: string; loadState: AsyncLoadState; onRetry: () => void; value: string }) {
  return (
    <div className="px-3 py-4 text-center">
      {loadState === "loading" ? (
        <div aria-label={`${label}を読み込み中`} className="mx-auto h-6 w-10 animate-pulse rounded-md bg-primary" role="status" />
      ) : loadState === "error" ? (
        <button className="action-secondary" onClick={onRetry} type="button">
          <RetryLabel />
        </button>
      ) : (
        <p className="text-lg font-bold text-text-primary">{value}</p>
      )}
      <p className="mt-1 text-xs font-semibold text-text-muted">{label}</p>
    </div>
  )
}

function ActivityList({ activities }: { activities: MeActivity[] }) {
  if (activities.length === 0) {
    return (
      <p className="mt-3 rounded-xl border border-border-default bg-card px-4 py-4 text-sm text-text-muted">
        表示できるActivityはまだありません
      </p>
    )
  }

  return (
    <div className="mt-3 grid gap-2">
      {activities.map((activity) => {
        const Icon = activity.kind === "post" ? FileText : NotebookPen
        return (
          <Link
            className="flex items-center gap-3 rounded-xl border border-border-default bg-card px-4 py-3 transition-colors hover:bg-hover"
            href={activity.href}
            key={activity.id}
          >
            <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-sidebar-active text-brand-light">
              <Icon aria-hidden className="h-4 w-4" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-bold text-text-primary">{activity.headline}</span>
              <span className="mt-1 block truncate text-xs text-text-muted">{activity.detail}</span>
            </span>
            <ChevronRight aria-hidden className="h-4 w-4 text-text-muted" />
          </Link>
        )
      })}
    </div>
  )
}
