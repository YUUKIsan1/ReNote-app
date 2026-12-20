"use client"

import Link from "next/link"
import { useEffect, useMemo, useState } from "react"
import { ArrowUpRight, RefreshCw, Search, UserPlus } from "lucide-react"
import { useConfirmDialog } from "@/components/common/ConfirmDialogProvider"
import { UserSearchDialog } from "@/components/people/UserSearchDialog"
import { createFollow, deleteFollow, fetchFollowNetwork, fetchFollowRecommendations } from "@/lib/api/follows"
import { ShareAppLink } from "@/components/me/ShareAppLink"
import type { FollowNetwork, FollowPerson } from "@/types/follows"
import type { SearchablePerson } from "@/types/people"

const EMPTY_NETWORK: FollowNetwork = { following: [], followers: [] }

type PeopleView = "following" | "followers"

export function PeoplePageClient() {
  const confirmRemove = useConfirmDialog()
  const [data, setData] = useState<FollowNetwork>(EMPTY_NETWORK)
  const [recommendations, setRecommendations] = useState<SearchablePerson[]>([])
  const [activeView, setActiveView] = useState<PeopleView>("following")
  const [query, setQuery] = useState("")
  const [dialogOpen, setDialogOpen] = useState(false)
  const [busyUserId, setBusyUserId] = useState<string | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const [loading, setLoading] = useState(true)
  const [notice, setNotice] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const visiblePeople = useMemo(() => {
    const people = data[activeView]
    const normalizedQuery = query.trim().toLocaleLowerCase()
    if (!normalizedQuery) return people

    return people.filter((person) =>
      [person.username, person.public_id].some((value) =>
        value?.toLocaleLowerCase().includes(normalizedQuery),
      ),
    )
  }, [activeView, data, query])

  async function refresh() {
    setRefreshing(true)
    try {
      const recommendationRequest = fetchFollowRecommendations().catch((recommendationError: unknown) => {
        console.warn("[people] failed to load recommendations", recommendationError)
        return []
      })
      const nextData = await fetchFollowNetwork()
      setData(nextData)
      setRecommendations(await recommendationRequest)
    } finally {
      setRefreshing(false)
    }
  }

  useEffect(() => {
    let active = true

    fetchFollowNetwork()
      .then((nextData) => {
        if (!active) return
        setData(nextData)
        setError(null)
      })
      .catch((loadError: unknown) => {
        console.error("[people] failed to load follow data", loadError)
        if (!active) return
        setData(EMPTY_NETWORK)
        setError(loadError instanceof Error ? loadError.message : "読み込みに失敗しました")
      })
      .finally(() => {
        if (active) setLoading(false)
      })

    fetchFollowRecommendations()
      .then((nextRecommendations) => {
        if (active) setRecommendations(nextRecommendations)
      })
      .catch((recommendationError: unknown) => {
        console.warn("[people] failed to load recommendations", recommendationError)
      })

    return () => {
      active = false
    }
  }, [])

  async function unfollow(person: FollowPerson) {
    const username = person.username ?? "user"
    const confirmed = await confirmRemove({
      title: `@${username} さんのフォローを解除しますか？`,
      description: "解除後も、相手の公開プロフィールは引き続き確認できます。",
      confirmLabel: "解除する",
    })
    if (!confirmed) return

    setBusyUserId(person.id)
    setNotice(null)
    setError(null)
    try {
      await deleteFollow(person.id)
      await refresh()
      setNotice(`@${username} さんのフォローを解除しました。`)
    } catch (unfollowError) {
      console.error("[people] failed to unfollow", unfollowError)
      setError("フォローを解除できませんでした。")
    } finally {
      setBusyUserId(null)
    }
  }

  return (
    <div className="mx-auto w-full max-w-5xl px-5 py-6 md:px-8 md:py-8">
      <header className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wider text-text-muted">PEOPLE</p>
          <h1 className="mt-2 text-xl font-bold text-text-primary">People</h1>
          <p className="mt-2 max-w-xl text-sm text-text-secondary">
            フォローする人を探し、つながりを管理できます。
          </p>
        </div>
        <button
          className="inline-flex h-10 shrink-0 items-center justify-center gap-2 rounded-lg bg-brand px-4 text-sm font-medium text-brand-foreground transition-colors hover:bg-brand-hover focus:outline-none focus:ring-2 focus:ring-brand/50"
          onClick={() => setDialogOpen(true)}
          type="button"
        >
          <UserPlus className="h-4 w-4" />
          人をフォロー
        </button>
      </header>

      <ShareAppLink />

      {(notice || error) && (
        <div
          className={`mt-4 rounded-lg border px-4 py-3 text-sm ${
            error
              ? "border-status-failed/30 bg-status-failed/10 text-status-failed"
              : "border-brand/30 bg-brand-muted text-text-primary"
          }`}
          role={error ? "alert" : "status"}
        >
          {error ?? notice}
        </div>
      )}

      <section className="mt-6 overflow-hidden rounded-lg border border-border-default bg-card shadow-sm">
        <div className="flex flex-col gap-4 border-b border-border-default p-4 lg:flex-row lg:items-center lg:justify-between">
          <div aria-label="Peopleの表示切替" className="flex items-center gap-1" role="tablist">
            <ViewTab
              active={activeView === "following"}
              label="フォロー中"
              onClick={() => setActiveView("following")}
            />
            <ViewTab
              active={activeView === "followers"}
              label="フォロワー"
              onClick={() => setActiveView("followers")}
            />
          </div>

          <div className="flex items-center gap-2">
            <label className="relative min-w-0 flex-1 lg:w-64" htmlFor="people-search">
              <span className="sr-only">Peopleを検索</span>
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-text-muted" />
              <input
                className="h-11 w-full rounded-lg border border-border-default bg-secondary pl-9 pr-3 md:h-9 text-sm text-text-primary outline-none placeholder:text-text-muted focus:ring-2 focus:ring-brand/50"
                id="people-search"
                onChange={(event) => setQuery(event.target.value)}
                placeholder="名前またはIDで検索"
                type="search"
                value={query}
              />
            </label>
            <button
              aria-label="Peopleを更新"
              className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-border-default md:h-9 md:w-9 text-text-secondary transition-colors hover:bg-hover hover:text-text-primary focus:outline-none focus:ring-2 focus:ring-brand/50 disabled:cursor-not-allowed disabled:opacity-40"
              disabled={refreshing}
              onClick={() => {
                setNotice(null)
                setError(null)
                refresh().catch((refreshError: unknown) => {
                  console.error("[people] failed to refresh", refreshError)
                  setError("最新状態を取得できませんでした。")
                })
              }}
              type="button"
            >
              <RefreshCw className={`h-4 w-4 ${refreshing ? "animate-spin" : ""}`} />
            </button>
          </div>
        </div>

        <PeopleTable
          activeView={activeView}
          busyUserId={busyUserId}
          loading={loading}
          onUnfollow={unfollow}
          people={visiblePeople}
          query={query}
        />
      </section>

      {!loading && recommendations.length > 0 && (
        <section aria-labelledby="people-recommendations" className="mt-8">
          <div className="flex items-baseline justify-between gap-3">
            <div>
              <p className="text-xs font-semibold uppercase tracking-wider text-text-muted">DISCOVER</p>
              <h2 className="mt-2 text-lg font-semibold text-text-primary" id="people-recommendations">
                おすすめ
              </h2>
            </div>
            <span className="text-xs text-text-muted">新しくつながる人</span>
          </div>
          <div className="mt-3 grid gap-2 sm:grid-cols-2">
            {recommendations.map((person) => (
              <RecommendationCard
                key={person.public_id ?? person.username ?? person.initials}
                onFollowed={async () => {
                  await refresh()
                  setNotice(`@${person.username ?? "user"} さんをフォローしました。`)
                }}
                person={person}
              />
            ))}
          </div>
        </section>
      )}

      {dialogOpen && (
        <UserSearchDialog
          onClose={() => setDialogOpen(false)}
          onFollowed={async (person) => {
            await refresh()
            setError(null)
            setNotice(`@${person.username ?? "user"} さんをフォローしました。`)
          }}
        />
      )}
    </div>
  )
}

function RecommendationCard({
  onFollowed,
  person,
}: {
  onFollowed: () => Promise<void>
  person: SearchablePerson
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const username = person.username ?? "user"

  async function follow() {
    if (busy || (!person.public_id && !person.username)) return

    setBusy(true)
    setError(null)
    try {
      await createFollow(person.public_id ? { public_id: person.public_id } : { username: person.username })
      await onFollowed()
    } catch {
      setError("フォローできませんでした。")
    } finally {
      setBusy(false)
    }
  }

  return (
    <article className="flex min-w-0 items-center gap-3 rounded-lg border border-border-default bg-card p-3">
      <Link
        aria-label={`@${username} のプロフィールを開く`}
        className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-brand-muted text-xs font-semibold text-text-primary md:h-9 md:w-9 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/50"
        href={`/u/${encodeURIComponent(username)}?from=people`}
      >
        {person.initials}
      </Link>
      <div className="min-w-0 flex-1">
        <Link className="block truncate text-sm font-semibold text-text-primary hover:text-brand" href={`/u/${encodeURIComponent(username)}?from=people`}>
          @{username}
        </Link>
        <p className="mt-0.5 truncate text-xs text-text-muted">{person.public_id ?? "ユーザーID未設定"}</p>
        {error && <p className="mt-1 text-xs text-status-failed">{error}</p>}
      </div>
      <button
        className="inline-flex h-11 shrink-0 items-center rounded-md bg-brand px-3 text-xs md:h-8 font-semibold text-brand-foreground transition-colors hover:bg-brand-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/50 disabled:cursor-not-allowed disabled:opacity-40"
        disabled={busy || (!person.public_id && !person.username)}
        onClick={() => void follow()}
        type="button"
      >
        {busy ? "処理中…" : "フォロー"}
      </button>
    </article>
  )
}

function ViewTab({
  active,
  label,
  onClick,
}: {
  active: boolean
  label: string
  onClick: () => void
}) {
  return (
    <button
      aria-selected={active}
      className={`inline-flex h-9 items-center gap-2 rounded-lg px-3 text-sm font-medium transition-colors focus:outline-none focus:ring-2 focus:ring-brand/50 ${
        active
          ? "bg-brand-muted text-text-primary"
          : "text-text-secondary hover:bg-hover hover:text-text-primary"
      }`}
      onClick={onClick}
      role="tab"
      type="button"
    >
      {label}
    </button>
  )
}

function PeopleTable({
  activeView,
  busyUserId,
  loading,
  onUnfollow,
  people,
  query,
}: {
  activeView: PeopleView
  busyUserId: string | null
  loading: boolean
  onUnfollow: (person: FollowPerson) => void
  people: FollowPerson[]
  query: string
}) {
  if (loading) return <PeopleTableSkeleton />

  if (people.length === 0) {
    const hasQuery = query.trim().length > 0
    return (
      <div className="px-6 py-16 text-center">
        <p className="text-sm font-medium text-text-secondary">
          {hasQuery
            ? "検索条件に一致する人はいません"
            : activeView === "following"
              ? "まだフォロー中の人はいません"
              : "まだフォロワーはいません"}
        </p>
        <p className="mt-2 text-xs text-text-muted">
          {hasQuery ? "名前またはユーザーIDを変えて検索してください。" : "新しいつながりはここに表示されます。"}
        </p>
      </div>
    )
  }

  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[680px]">
        <caption className="sr-only">
          {activeView === "following" ? "フォロー中のPeople一覧" : "フォロワー一覧"}
        </caption>
        <thead className="bg-secondary/60">
          <tr className="border-b border-border-default">
            <th className="px-4 py-3 text-left text-xs font-semibold text-text-muted" scope="col">
              ユーザー
            </th>
            <th className="px-4 py-3 text-left text-xs font-semibold text-text-muted" scope="col">
              ユーザーID
            </th>
            <th className="px-4 py-3 text-left text-xs font-semibold text-text-muted" scope="col">
              関係
            </th>
            <th className="px-4 py-3 text-right text-xs font-semibold text-text-muted" scope="col">
              操作
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border-default">
          {people.map((person) => (
            <PersonRow
              activeView={activeView}
              busy={busyUserId === person.id}
              key={person.id}
              onUnfollow={onUnfollow}
              person={person}
            />
          ))}
        </tbody>
      </table>
    </div>
  )
}

function PersonRow({
  activeView,
  busy,
  onUnfollow,
  person,
}: {
  activeView: PeopleView
  busy: boolean
  onUnfollow: (person: FollowPerson) => void
  person: FollowPerson
}) {
  const username = person.username ?? "user"
  const profileHref = `/u/${person.username ?? ""}`

  return (
    <tr className="transition-colors hover:bg-hover/70">
      <td className="px-4 py-3">
        <Link
          className="flex min-w-0 items-center gap-3 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand/50"
          href={profileHref}
        >
          <span
            aria-label={`@${username}`}
            className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-brand-muted text-xs font-semibold text-text-primary ring-1 ring-border-default md:h-8 md:w-8"
            role="img"
          >
            {person.initials}
          </span>
          <span className="truncate text-sm font-semibold text-text-primary">@{username}</span>
        </Link>
      </td>
      <td className="px-4 py-3 font-mono text-xs text-text-secondary">
        {person.public_id ?? "未設定"}
      </td>
      <td className="px-4 py-3">
        <span className="inline-flex items-center gap-2 text-xs text-text-secondary">
          <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-brand" />
          {activeView === "following" ? "フォロー中" : "フォロワー"}
        </span>
      </td>
      <td className="px-4 py-3">
        <div className="flex items-center justify-end gap-2">
          {activeView === "following" && (
            <button
              className="inline-flex h-11 items-center justify-center rounded-lg px-3 text-xs font-medium md:h-8 text-text-secondary transition-colors hover:bg-hover hover:text-status-failed focus:outline-none focus:ring-2 focus:ring-brand/50 disabled:cursor-not-allowed disabled:opacity-40"
              disabled={busy}
              onClick={() => onUnfollow(person)}
              type="button"
            >
              {busy ? "処理中…" : "解除"}
            </button>
          )}
          <Link
            aria-label={`@${username} のプロフィールを開く`}
            className="inline-flex h-11 w-11 items-center justify-center rounded-lg text-text-secondary md:h-8 md:w-8 transition-colors hover:bg-hover hover:text-text-primary focus:outline-none focus:ring-2 focus:ring-brand/50"
            href={profileHref}
          >
            <ArrowUpRight className="h-4 w-4" />
          </Link>
        </div>
      </td>
    </tr>
  )
}

function PeopleTableSkeleton() {
  return (
    <div aria-label="Peopleを読み込み中" className="divide-y divide-border-default" role="status">
      {[0, 1, 2, 3].map((item) => (
        <div className="flex h-14 animate-pulse items-center gap-3 px-4" key={item}>
          <div className="h-8 w-8 rounded-full bg-hover" />
          <div className="h-3 w-32 rounded bg-hover" />
          <div className="ml-auto h-3 w-20 rounded bg-hover" />
        </div>
      ))}
    </div>
  )
}
