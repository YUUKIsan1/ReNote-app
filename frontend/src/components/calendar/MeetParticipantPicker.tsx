"use client"

import { LoadingRows } from "@/components/common/LoadingRows"
import { useEffect, useState } from "react"
import { Search, UserPlus, Users, X } from "lucide-react"
import { searchPeople } from "@/lib/api/people"
import type { Person } from "@/types/people"

export function MeetParticipantPicker({
  selectedIds,
  selectedPeople,
  onChange,
  suggestions = [],
  statusFor,
}: {
  selectedIds: string[]
  selectedPeople: Person[]
  onChange: (people: Person[]) => void
  suggestions?: Person[]
  statusFor?: (personId: string) => string | null
}) {
  const [query, setQuery] = useState("")
  const [results, setResults] = useState<Person[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const nextQuery = query.trim()
    if (nextQuery.length < 2) {
      return
    }

    let active = true
    const timer = window.setTimeout(() => {
      setLoading(true)
      setError(null)
      searchPeople(nextQuery)
        .then((nextResults) => {
          if (!active) return
          setResults(nextResults.filter((person) => !selectedIds.includes(person.id)))
        })
        .catch((searchError: unknown) => {
          if (!active) return
          console.error("[meet] failed to search people", searchError)
          setError("ユーザー検索に失敗しました")
          setResults([])
        })
        .finally(() => {
          if (!active) return
          setLoading(false)
        })
    }, 300)

    return () => {
      active = false
      window.clearTimeout(timer)
    }
  }, [query, selectedIds])

  function addPerson(person: Person) {
    if (selectedIds.includes(person.id)) return
    onChange([...selectedPeople, person])
    setQuery("")
    setResults([])
  }

  function removePerson(id: string) {
    onChange(selectedPeople.filter((person) => person.id !== id))
  }

  const suggestionCandidates = suggestions.filter((person) => !selectedIds.includes(person.id))
  const showSearchResults = query.trim().length >= 2

  return (
    <div className="grid gap-3">
      <p className="flex items-center gap-2 text-sm font-semibold text-text-primary">
        <Users className="h-4 w-4 text-brand" />
        相手を検索して指定
      </p>
      <p className="text-xs text-text-muted">
        送信すると相手の通知に招待が届きます。@ユーザー名 か ユーザーID（rn_…）で検索できます。
      </p>

      <label className="relative block">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-text-muted" />
        <input
          aria-label="ミーティング相手を検索"
          className="h-10 w-full rounded-md border border-border-default bg-primary pl-9 pr-3 text-sm text-text-primary outline-none placeholder:text-text-muted focus:border-brand focus:ring-2 focus:ring-brand/40"
          onChange={(event) => {
            const nextValue = event.target.value
            setQuery(nextValue)
            if (nextValue.trim().length < 2) {
              setResults([])
              setError(null)
              setLoading(false)
            }
          }}
          placeholder="@username または rn_…"
          value={query}
        />
      </label>

      {error && <p className="text-sm text-status-failed">{error}</p>}

      {selectedPeople.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {selectedPeople.map((person) => (
            <button
              aria-label={`@${person.username ?? "user"} を外す`}
              className="inline-flex h-8 items-center gap-2 rounded-md border border-brand/40 bg-brand-muted px-3 text-xs font-semibold text-brand hover:bg-hover"
              key={person.id}
              onClick={() => removePerson(person.id)}
              type="button"
            >
              <span className="grid h-5 w-5 place-items-center rounded-full bg-brand/20 text-[10px]">
                {person.initials}
              </span>
              @{person.username ?? "user"}
              {statusFor?.(person.id) && (
                <span className="text-[10px] font-normal opacity-80">{statusFor(person.id)}</span>
              )}
              <X aria-hidden className="h-3.5 w-3.5" />
            </button>
          ))}
        </div>
      )}

      {showSearchResults ? (
        <div className="overflow-hidden rounded-md border border-border-default bg-primary">
          {loading ? (
            <LoadingRows label="検索中…" rows={2} className="p-3" />
          ) : results.length === 0 ? (
            <p className="p-3 text-sm text-text-muted">該当するユーザーがいません。</p>
          ) : (
            <div className="divide-y divide-border-default">
              {results.map((person) => (
                <button
                  className="flex w-full items-center justify-between gap-3 px-3 py-2.5 text-left text-sm font-semibold text-text-secondary transition-colors hover:bg-hover hover:text-text-primary"
                  key={person.id}
                  onClick={() => addPerson(person)}
                  type="button"
                >
                  <span className="inline-flex min-w-0 items-center gap-2">
                    <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-sidebar-active text-[11px]">
                      {person.initials}
                    </span>
                    <span className="truncate">@{person.username ?? "user"}</span>
                  </span>
                  <span className="inline-flex items-center gap-1 text-xs text-brand">
                    <UserPlus className="h-3.5 w-3.5" />
                    追加
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
      ) : suggestionCandidates.length > 0 ? (
        <div className="grid gap-2">
          <p className="text-xs font-semibold text-text-muted">フォロー中から選ぶ</p>
          {suggestionCandidates.slice(0, 8).map((person) => (
            <button
              className="flex items-center justify-between rounded-md border border-border-default bg-primary px-3 py-2 text-left text-sm font-semibold text-text-secondary transition-colors hover:bg-hover hover:text-text-primary"
              key={person.id}
              onClick={() => addPerson(person)}
              type="button"
            >
              @{person.username ?? "user"}
              <span className="text-xs text-brand">追加</span>
            </button>
          ))}
        </div>
      ) : (
        <p className="text-sm text-text-muted">2文字以上入力して相手を検索してください。</p>
      )}
    </div>
  )
}
