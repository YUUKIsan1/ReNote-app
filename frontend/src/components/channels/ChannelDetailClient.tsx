"use client"

import { ActionSpinner } from "@/components/common/ActionFeedback"
import Link from "next/link"
import { useParams, useRouter, useSearchParams } from "next/navigation"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { Hash, Search, Send, Settings, Timer, Trash2, UserPlus, Users } from "lucide-react"
import { ChannelCreatedClient } from "@/components/channels/ChannelCreatedClient"
import { ChannelInviteShareRow } from "@/components/channels/ChannelInviteShareRow"
import { ChannelScreenHeader } from "@/components/channels/ChannelScreenHeader"
import { PageLoading } from "@/components/common/PageLoading"
import { useConfirmDialog } from "@/components/common/ConfirmDialogProvider"
import {
  addChannelMember,
  fetchChannel,
  deleteChannelFocusLog,
  fetchChannelFocusLogs,
  fetchChannelMembers,
  fetchChannelMemos,
  leaveChannel,
  removeChannelMember,
} from "@/lib/api/channels"
import { createMemo } from "@/lib/api/memos"
import { ChannelWorkRoom, useRoomRefresh } from "./ChannelWorkRoom"
import { channelTimeline, focusLogText } from "@/lib/channels/focus-log"
import { ApiException } from "@/lib/api/client"
import { fetchFocusState } from "@/lib/api/focus"
import { searchPeople } from "@/lib/api/people"
import type { MemoRecord } from "@/lib/api/memos"
import type { Channel, ChannelMembership } from "@/types/channel"
import type { FocusLog, FocusState } from "@/types/focus"
import type { Person } from "@/types/people"

export function ChannelDetailClient() {
  const params = useParams<{ slug: string }>()
  return <ChannelDetail key={params.slug} slug={params.slug} />
}

function ChannelDetail({ slug }: { slug: string }) {
  const searchParams = useSearchParams()
  const justCreated = searchParams.get("created") === "1"
  const [channel, setChannel] = useState<Channel | null>(null)
  const [memos, setMemos] = useState<MemoRecord[]>([])
  const [members, setMembers] = useState<ChannelMembership[]>([])
  const [focusState, setFocusState] = useState<FocusState | null>(null)
  const [composerText, setComposerText] = useState("")
  const [posting, setPosting] = useState(false)
  const [postRefresh, setPostRefresh] = useState<"loading" | "failed" | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [logs, setLogs] = useState<FocusLog[]>([])
  const [logError, setLogError] = useState("")
  const [removed, setRemoved] = useState<string[]>([])
  const [deleting, setDeleting] = useState<string | null>(null)
  const confirmDelete = useConfirmDialog()
  const timeline = useMemo(() => channelTimeline(memos, logs.filter(log => !removed.includes(log.id))), [memos, logs, removed])
  const generation = useRef(0)
  const refresh = useCallback(() => {
    const current = ++generation.current
    function handleError(reason: unknown) {
      if (generation.current !== current) return
      if (reason instanceof ApiException && [401, 403, 404].includes(reason.status)) {
        setChannel(null)
        setError("チャンネルを表示できません")
      } else {
        setLogError("集中状況を更新できませんでした")
      }
    }
    setLogError("")
    void fetchFocusState(slug, { includeSummary: false }).then(state => {
      if (generation.current === current) setFocusState(state)
    }, handleError)
    void fetchChannelFocusLogs(slug).then(items => {
      if (generation.current === current) setLogs(items)
    }, handleError)
  }, [slug])
  useRoomRefresh(refresh, true)

  async function removeLog(id: string) {
    if (deleting || !await confirmDelete({
      title: "完了ログを削除しますか？",
      description: "タイムラインから消えます。集中時間の記録は残ります。",
      confirmLabel: "削除",
    })) return
    setDeleting(id)
    try {
      await deleteChannelFocusLog(slug, id)
      setRemoved(ids => [...ids, id])
    } catch {
      setLogError("完了ログを削除できませんでした")
    } finally {
      setDeleting(null)
    }
  }

  useEffect(() => {
    let active = true
    Promise.all([fetchChannel(slug), fetchChannelMemos(slug)])
      .then(([channelData, memoData]) => {
        if (!active) return
        setChannel(channelData)
        setMemos(memoData.data)
      })
      .catch((fetchError: unknown) => {
        console.error("[channels] failed to fetch channel detail", fetchError)
        if (active) setError("チャンネルを取得できませんでした")
      })
      .finally(() => {
        if (active) setLoading(false)
      })

    fetchChannelMembers(slug)
      .then((memberData) => {
        if (active) setMembers(memberData)
      })
      .catch((memberError: unknown) => console.warn("[channels] failed to fetch members", memberError))

    return () => {
      active = false
    }
  }, [slug])

  // The POST is already acknowledged. A retry here must only read the list.
  async function reloadPostedMemos() {
    if (postRefresh === "loading") return
    setPostRefresh("loading")
    try {
      const { data } = await fetchChannelMemos(slug)
      setMemos(data)
      setPostRefresh(data.length ? null : "failed")
    } catch (reason) {
      if (reason instanceof ApiException && [401, 403, 404].includes(reason.status)) {
        setChannel(null)
        setError("送信済みです。チャンネルを表示できません。")
        return
      }
      setPostRefresh("failed")
    }
  }

  async function handlePost() {
    if (!channel || !composerText.trim() || posting || postRefresh === "loading") return
    setPosting(true)
    setError(null)
    try {
      const memo = await createMemo({
        memo_text: composerText.trim(),
        mode: "quick",
        channel_ids: [channel.id],
      })
      setChannel((current) => current && { ...current, memo_count: current.memo_count + 1 })
      setComposerText(current => current === composerText ? "" : current)
      if (memo) setMemos((items) => [memo, ...items])
      else await reloadPostedMemos()
    } catch (postError) {
      console.error("[channels] failed to create channel note", postError)
      setError("一言を送れませんでした")
    } finally {
      setPosting(false)
    }
  }

  if (loading) return <PageLoading label="チャンネルを読み込み中…" />

  if (channel && justCreated) {
    return <ChannelCreatedClient channel={channel} />
  }

  if (!channel) {
    return (
      <main className="mx-auto w-full max-w-6xl px-5 py-6 pb-28 md:px-8 md:pb-6">
        <ChannelScreenHeader backHref="/channels" backLabel="Channelへ戻る" title="Channel" />
        <p className="mt-8 rounded-lg border border-border-default bg-card p-8 text-center text-sm text-text-muted">
          {error ?? "チャンネルが見つかりません"}
        </p>
      </main>
    )
  }

  return (
    <main className="mx-auto w-full max-w-6xl px-5 py-6 pb-28 md:px-8 md:pb-6">
      <ChannelScreenHeader
        actions={
          <>
            {channel.current_user_role === "owner" && (
              <Link
                aria-label="チャンネルを編集"
                className="action-icon"
                href={`/channels/${channel.slug}/edit`}
              >
                <Settings aria-hidden className="h-4 w-4" />
              </Link>
            )}
          </>
        }
        backHref="/channels"
        backLabel="Channelへ戻る"
        description={channel.description || "同じ目標で集中する場所"}
        title={`#${channel.name}`}
      />

      <div className="mt-5 grid gap-5 lg:grid-cols-[minmax(0,1fr)_280px]">
        <div className="min-w-0 space-y-5">
          <ChannelWorkRoom channel={channel} state={focusState} />
          {logError && <p className="text-sm text-status-failed" role="alert">{logError}</p>}
          <section className="min-w-0 overflow-hidden rounded-lg border border-border-default bg-card">
            <div className="min-h-[320px] space-y-2 p-3 sm:p-5">
              {postRefresh === "loading" && (
                <p className="text-sm text-text-secondary" role="status">送信済みです。一覧を更新しています…</p>
              )}
              {postRefresh === "failed" && (
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-sm text-text-secondary" role="status">送信済みです。一覧を更新できませんでした。</p>
                  <button className="action-secondary" type="button" disabled={posting} onClick={() => void reloadPostedMemos()}>
                    一覧を再読み込み
                  </button>
                </div>
              )}
              {!postRefresh && timeline.length === 0 ? (
                <div className="grid min-h-[280px] place-items-center text-center">
                  <div>
                    <Hash aria-hidden className="mx-auto h-6 w-6 text-text-muted" />
                    <h2 className="mt-3 text-sm font-semibold text-text-primary">最初の一言を残しましょう</h2>
                    <p className="mt-1 text-xs text-text-muted">集中の前後に、いま取り組むことを短く残せます。</p>
                  </div>
                </div>
              ) : (
                timeline.map(entry => entry.kind === "memo" ? (
                  <ChannelNote channelSlug={channel.slug} key={`memo-${entry.item.id}`} memo={entry.item} />
                ) : (
                  <CompletionLog key={`log-${entry.item.id}`} log={entry.item} busy={deleting === entry.item.id} onDelete={removeLog} />
                ))
              )}
            </div>

            <div className="border-t border-border-default bg-primary p-3 sm:p-4">
              <label className="sr-only" htmlFor="channel-note">
                一言
              </label>
              <div className="flex items-end gap-3 rounded-lg border border-border-default bg-card p-2 focus-within:border-brand/60 focus-within:ring-2 focus-within:ring-brand/20">
                <textarea
                  className="min-h-12 min-w-0 flex-1 resize-none bg-transparent px-2 py-2 text-sm leading-6 text-text-primary outline-none placeholder:text-text-muted"
                  id="channel-note"
                  maxLength={4_000}
                  onChange={(event) => setComposerText(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                      event.preventDefault()
                      void handlePost()
                    }
                  }}
                  placeholder={`#${channel.name} に一言を書く`}
                  value={composerText}
                />
                <button
                  aria-busy={posting}
                  aria-label="一言を送る"
                  className="action-icon-primary shrink-0"
                  disabled={!composerText.trim() || posting || postRefresh === "loading"}
                  onClick={() => void handlePost()}
                  type="button"
                >
                  {posting ? <ActionSpinner /> : <Send aria-hidden className="h-4 w-4" />}
                </button>
              </div>
              <p className="mt-2 px-1 text-[11px] text-text-muted">⌘/Ctrl + Enter で送る</p>
              {error && (
                <p className="mt-2 px-1 text-xs text-status-failed" role="alert">
                  {error}
                </p>
              )}
            </div>
          </section>
        </div>

        <ChannelMembersPanel
          channel={channel}
          members={members}
          onChannelChange={setChannel}
          onMembersChange={setMembers}
        />
      </div>
    </main>
  )
}

function CompletionLog({ log, busy, onDelete }: { log: FocusLog; busy: boolean; onDelete: (id: string) => void }) {
  return (
    <article className="flex items-start gap-2 rounded-lg bg-hover/50 px-3 py-2 text-xs leading-5 text-text-muted">
      <Timer className="mt-1 size-4 shrink-0" aria-hidden />
      <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
        <div className="flex items-baseline gap-2">
          <span className="truncate">{log.user.display_name}</span>
          <time className="shrink-0" dateTime={log.ended_at}>{formatTimestamp(log.ended_at)}</time>
        </div>
        <p className="text-text-secondary">{focusLogText(log)}</p>
        {log.completion_note && <p>{log.completion_note}</p>}
      </div>
      {log.can_delete && (
        <button aria-label="完了ログを削除" className="action-icon-danger min-h-11 min-w-11" type="button"
          disabled={busy} onClick={() => onDelete(log.id)}>
          {busy ? <ActionSpinner /> : <Trash2 aria-hidden className="size-4" />}
        </button>
      )}
    </article>
  )
}

function ChannelNote({ channelSlug, memo }: { channelSlug: string; memo: MemoRecord }) {
  const ownerName = memo.owner?.display_name ?? memo.owner?.username ?? "You"
  const initials = memo.owner?.initials ?? "ME"

  return (
    <article className="flex items-start gap-3 rounded-lg px-3 py-3">
      <span
        aria-label={ownerName}
        className="grid h-9 w-9 shrink-0 place-items-center rounded-full border border-border-default bg-primary text-xs font-semibold text-text-secondary"
        role="img"
      >
        {initials}
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline gap-2">
          <span className="truncate text-sm font-semibold text-text-primary">{ownerName}</span>
          <time className="shrink-0 text-[11px] text-text-muted">{formatTimestamp(memo.created_at)}</time>
        </div>
        <p className="mt-1 whitespace-pre-wrap text-sm leading-6 text-text-secondary">{memo.memo_text}</p>
        <Link
          className="mt-2 inline-flex text-xs font-semibold text-text-muted transition-colors hover:text-text-primary"
          href={`/memos/${memo.id}?return_to=${encodeURIComponent(`/channels/${channelSlug}`)}`}
        >
          詳細
        </Link>
      </div>
    </article>
  )
}

function ChannelMembersPanel({
  channel,
  members,
  onChannelChange,
  onMembersChange,
}: {
  channel: Channel
  members: ChannelMembership[]
  onChannelChange: (channel: Channel) => void
  onMembersChange: (members: ChannelMembership[]) => void
}) {
  const [query, setQuery] = useState("")
  const [results, setResults] = useState<Person[] | null>(null)
  const [searchFailed, setSearchFailed] = useState(false)
  const memberSearch = useRef<HTMLDivElement>(null)
  const router = useRouter()
  const confirmLeave = useConfirmDialog()
  const [savingId, setSavingId] = useState<string | null>(null)
  const [leaving, setLeaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const normalized = query.trim()
    if ([...normalized.replace(/^@/, "").trim()].length < 2) return
    let active = true
    const timer = window.setTimeout(() => {
      searchPeople(normalized)
        .then((people) => {
          if (!active) return
          setSearchFailed(false)
          setResults(people.filter(person => person.id !== channel.owner.id && !members.some(member => member.user.id === person.id)))
        })
        .catch(() => { if (active) setSearchFailed(true) })
    }, 250)
    return () => {
      active = false
      window.clearTimeout(timer)
    }
  }, [channel.owner.id, members, query])

  useEffect(() => {
    const panel = memberSearch.current
    if ((results || searchFailed) && panel?.contains(document.activeElement)) {
      panel.scrollIntoView({ block: "nearest" })
    }
  }, [results, searchFailed])

  async function addMember(person: Person) {
    setSavingId(person.id)
    setError(null)
    try {
      const membership = await addChannelMember(channel.slug, {
        username: person.username,
        public_id: person.public_id,
      })
      const next = [...members, membership]
      onMembersChange(next)
      onChannelChange({ ...channel, member_count: next.length })
      setQuery("")
      setResults(null)
    } catch (addError) {
      if (addError instanceof ApiException && addError.status === 404) {
        setResults(current => current?.filter(item => item.id !== person.id) ?? null)
        return
      }
      console.error("[channels] failed to add member", addError)
      setError("メンバーを追加できませんでした")
    } finally {
      setSavingId(null)
    }
  }

  async function leave() {
    if (leaving) return
    const confirmed = await confirmLeave({
      title: "このChannelから退出しますか？",
      description: "退出しても、これまでの投稿はChannelに残ります。",
      confirmLabel: "退出する",
    })
    if (!confirmed) return
    setLeaving(true)
    setError(null)
    try {
      await leaveChannel(channel.slug)
      router.push("/channels")
    } catch (leaveError) {
      console.error("[channels] failed to leave channel", leaveError)
      setError("退出できませんでした")
      setLeaving(false)
    }
  }

  async function removeMember(membership: ChannelMembership) {
    setSavingId(membership.user.id)
    setError(null)
    try {
      await removeChannelMember(channel.slug, membership.user.id)
      const next = members.filter((item) => item.id !== membership.id)
      onMembersChange(next)
      onChannelChange({ ...channel, member_count: next.length })
    } catch (removeError) {
      console.error("[channels] failed to remove member", removeError)
      setError("メンバーを削除できませんでした")
    } finally {
      setSavingId(null)
    }
  }

  return (
    <aside className="h-fit rounded-lg border border-border-default bg-card p-4">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Users aria-hidden className="h-4 w-4 text-text-muted" />
          <h2 className="text-sm font-semibold text-text-primary">メンバー</h2>
        </div>
        <span className="text-xs tabular-nums text-text-muted">{members.length}</span>
      </div>

      <div className="mt-4 space-y-2">
        {members.map((membership) => (
          <div className="flex items-center gap-2 rounded-md px-2 py-2 hover:bg-hover/40" key={membership.id}>
            <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full border border-border-default bg-primary text-[11px] font-semibold text-text-secondary">
              {membership.user.initials}
            </span>
            <div className="min-w-0 flex-1">
              <p className="truncate text-xs font-semibold text-text-primary">
                {membership.user.display_name ?? membership.user.username}
              </p>
              <p className="truncate text-[11px] text-text-muted">
                {membership.role === "owner" ? "オーナー" : `@${membership.user.username}`}
              </p>
            </div>
            {channel.current_user_role === "owner" && membership.role !== "owner" && (
              <button
                aria-busy={savingId === membership.user.id}
                aria-label={`${membership.user.display_name ?? membership.user.username}を削除`}
                className="action-icon-danger"
                disabled={savingId === membership.user.id}
                onClick={() => void removeMember(membership)}
                type="button"
              >
                {savingId === membership.user.id ? <ActionSpinner /> : <Trash2 aria-hidden className="h-3.5 w-3.5" />}
              </button>
            )}
          </div>
        ))}
      </div>

      {channel.current_user_role === "owner" && (
        <div className="mt-4 border-t border-border-default pt-1">
          <ChannelInviteShareRow slug={channel.slug} visibility={channel.visibility} />
        </div>
      )}

      {channel.current_user_role === "member" && (
        <div className="mt-4 border-t border-border-default pt-4">
          <button
            aria-busy={leaving}
            className="action-secondary w-full"
            disabled={leaving}
            onClick={() => void leave()}
            type="button"
          >
            {leaving ? "退出中…" : "退出する"}
          </button>
          {error && (
            <p className="mt-2 text-xs text-status-failed" role="alert">
              {error}
            </p>
          )}
        </div>
      )}

      {channel.current_user_role === "owner" && (
        <div
          ref={memberSearch}
          className="mt-4 scroll-mb-[calc(9.5rem+env(safe-area-inset-bottom))] border-t border-border-default pt-4 md:scroll-mb-24 [[data-keyboard-open]_&]:scroll-mb-2"
        >
          <label className="text-xs font-semibold text-text-secondary" htmlFor="channel-member-search">
            メンバーを追加
          </label>
          <label
            className="mt-2 flex h-11 cursor-text items-stretch gap-2 rounded-md border border-border-default bg-primary px-2 focus-within:border-brand/60 focus-within:ring-2 focus-within:ring-brand/20 md:h-9"
            htmlFor="channel-member-search"
          >
            <Search aria-hidden className="h-3.5 w-3.5 shrink-0 self-center text-text-muted" />
            <input
              type="search"
              autoComplete="off"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              className="h-full min-w-0 flex-1 bg-transparent text-xs text-text-primary outline-none placeholder:text-text-muted"
              id="channel-member-search"
              onChange={(event) => {
                setSearchFailed(false)
                setQuery(event.target.value)
                setResults(null)
              }}
              placeholder="ユーザー名を2文字以上入力"
              value={query}
            />
          </label>
          {searchFailed && <p role="alert" className="mt-2 text-xs text-status-failed">ユーザーを検索できませんでした。</p>}
          {results?.length === 0 && <p role="status" className="mt-2 text-xs text-text-secondary">追加できるユーザーが見つかりません。</p>}
          {results && results.length > 0 && (
            <div
              role="group"
              aria-label="メンバー候補"
              className="mt-1 max-h-[min(10rem,35dvh)] overflow-y-auto rounded-md border border-border-default bg-primary p-1"
            >
              {results.slice(0, 5).map((person) => (
                <button
                  className="flex min-h-11 w-full items-center gap-2 rounded px-2 py-2 text-left transition-colors hover:bg-hover disabled:opacity-40"
                  disabled={savingId !== null}
                  key={person.id}
                  onClick={() => void addMember(person)}
                  type="button"
                >
                  <span className="grid h-7 w-7 place-items-center rounded-full bg-card text-[10px] font-semibold text-text-secondary">
                    {person.initials}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-xs text-text-primary">
                    {person.display_name && <span className="block truncate font-semibold">{person.display_name}</span>}
                    <span className="block truncate text-text-secondary">{person.username ? `@${person.username}` : person.public_id}</span>
                  </span>
                  <UserPlus aria-hidden className="h-3.5 w-3.5 text-text-muted" />
                </button>
              ))}
            </div>
          )}
          {error && (
            <p className="mt-2 text-xs text-status-failed" role="alert">
              {error}
            </p>
          )}
        </div>
      )}
    </aside>
  )
}

function formatTimestamp(iso: string): string {
  return new Intl.DateTimeFormat("ja-JP", {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(iso))
}
