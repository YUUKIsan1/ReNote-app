"use client"

import { useEffect, useState } from "react"
import { Search, UserPlus, X } from "lucide-react"
import { createFollow, searchFollowCandidates } from "@/lib/api/follows"
import type { SearchablePerson } from "@/types/people"

interface UserSearchDialogProps {
  onClose: () => void
  onFollowed: (person: SearchablePerson) => Promise<void>
}

export function UserSearchDialog({ onClose, onFollowed }: UserSearchDialogProps) {
  const [query, setQuery] = useState("")
  const [results, setResults] = useState<SearchablePerson[]>([])
  const [loading, setLoading] = useState(false)
  const [busyPublicId, setBusyPublicId] = useState<string | null>(null)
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
      searchFollowCandidates(nextQuery)
        .then((nextResults) => {
          if (!active) return
          setResults(nextResults)
        })
        .catch((searchError: unknown) => {
          if (!active) return
          console.error("[people] failed to search users", searchError)
          setError("検索に失敗しました")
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
  }, [query])

  async function followPerson(person: SearchablePerson) {
    if (!person.public_id || busyPublicId) return

    setBusyPublicId(person.public_id)
    setError(null)

    try {
      await createFollow({ public_id: person.public_id })
      await onFollowed(person)
      onClose()
    } catch (followError) {
      console.error("[people] failed to follow user", followError)
      setError("フォローできませんでした")
    } finally {
      setBusyPublicId(null)
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 px-4">
      <section className="w-full max-w-xl rounded-lg border border-border-default bg-card shadow-md">
        <div className="flex items-center justify-between border-b border-border-default px-5 py-4">
          <div>
            <h2 className="text-base font-semibold text-text-primary">ユーザーを検索</h2>
            <p className="mt-1 text-xs text-text-muted">
              @ユーザー名 か ユーザーID（rn_…）で探し、すぐにフォローできます。
            </p>
          </div>
          <button
            aria-label="Close search dialog"
            className="grid h-8 w-8 place-items-center rounded-md text-text-muted transition-colors hover:bg-hover hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
            onClick={onClose}
            type="button"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-4 p-5">
          <label className="relative block">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-text-muted" />
            <input
              className="h-10 w-full rounded-lg border border-border-default bg-secondary pl-9 pr-3 text-sm text-text-primary outline-none placeholder:text-text-muted focus:border-brand/60 focus:ring-2 focus:ring-brand/20"
              onChange={(event) => {
                const nextValue = event.target.value
                setQuery(nextValue)
                if (nextValue.trim().length < 2) {
                  setResults([])
                }
              }}
              placeholder="@ユーザー名 または ユーザーID（rn_…）"
              type="search"
              value={query}
            />
          </label>

          <div className="min-h-28 rounded-lg border border-border-default bg-primary p-2">
            {query.trim().length < 2 ? (
              <p className="px-3 py-8 text-center text-sm text-text-muted">
                @ユーザー名 または ユーザーID（rn_…）を2文字以上入力してください
              </p>
            ) : loading ? (
              <p className="px-3 py-8 text-center text-sm text-text-muted">検索中...</p>
            ) : results.length === 0 ? (
              <p className="px-3 py-8 text-center text-sm text-text-muted">
                見つかりません。メールアドレスでは検索できません。
              </p>
            ) : (
              <div className="space-y-1">
                {results.map((person) => (
                  <div
                    className="flex w-full items-center gap-3 rounded-md px-3 py-2"
                    key={person.public_id ?? person.username ?? person.initials}
                  >
                    <span className="grid h-8 w-8 shrink-0 place-items-center rounded-md bg-secondary text-xs font-semibold text-text-primary ring-1 ring-border-default">
                      {person.initials}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-semibold text-text-primary">
                        @{person.username ?? "user"}
                      </span>
                      <span className="block truncate text-xs text-text-muted">
                        ユーザーID: {person.public_id ?? "未設定"}
                      </span>
                    </span>
                    <button
                      className="inline-flex h-8 items-center gap-1.5 rounded-md bg-brand px-3 text-xs font-semibold text-brand-foreground transition-colors hover:bg-brand-hover disabled:opacity-40"
                      disabled={!person.public_id || busyPublicId === person.public_id}
                      onClick={() => void followPerson(person)}
                      type="button"
                    >
                      <UserPlus className="h-3.5 w-3.5" />
                      {busyPublicId === person.public_id ? "処理中…" : "フォロー"}
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          {error && (
            <p className="rounded-lg border border-status-failed/30 bg-status-failed/10 px-3 py-2 text-sm text-status-failed">
              {error}
            </p>
          )}

          <div className="flex justify-end">
            <button
              className="inline-flex h-10 items-center rounded-lg border border-border-default px-4 text-sm font-medium text-text-secondary transition-colors hover:bg-hover hover:text-text-primary"
              onClick={onClose}
              type="button"
            >
              閉じる
            </button>
          </div>
        </div>
      </section>
    </div>
  )
}
