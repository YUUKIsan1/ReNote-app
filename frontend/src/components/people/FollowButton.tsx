"use client"

import { useEffect, useState } from "react"
import { usePathname } from "next/navigation"
import { UserPlus, UserMinus } from "lucide-react"
import { createFollow, deleteFollow, fetchFollowRelation } from "@/lib/api/follows"
import { createSupabaseBrowserClient } from "@/lib/supabase/client"
import { guestRegisterReturnPath } from "@/lib/auth/redirects"
import { useGuestGate } from "@/lib/auth/guest-gate"
import type { FollowRelation } from "@/types/follows"
import { ApiException } from "@/lib/api/client"
import { useConfirmDialog } from "@/components/common/ConfirmDialogProvider"

export function FollowButton({
  username,
  publicId,
}: {
  username: string
  publicId?: string
  initials?: string
}) {
  const pathname = usePathname()
  const { openRegisterGate } = useGuestGate()
  const confirmRemove = useConfirmDialog()
  const [signedIn, setSignedIn] = useState<boolean | null>(null)
  const [relation, setRelation] = useState<FollowRelation | null>(null)
  const [relationLoading, setRelationLoading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let active = true
    const supabase = createSupabaseBrowserClient()

    supabase.auth
      .getSession()
      .then(({ data }) => {
        if (!active) return
        const hasSession = Boolean(data.session)
        setSignedIn(hasSession)
        if (!hasSession) return

        setRelation(null)
        setRelationLoading(true)
        setError(null)
        return fetchFollowRelation(username)
          .then((next) => {
            if (active) setRelation(next)
          })
          .catch(() => {
            if (active) setError("フォロー状態を確認できませんでした。")
          })
          .finally(() => {
            if (active) setRelationLoading(false)
          })
      })
      .catch(() => {
        if (active) setSignedIn(false)
      })

    return () => {
      active = false
    }
  }, [username])

  if (signedIn === null) return null
  if (!signedIn) {
    return (
      <button
        className="inline-flex h-9 items-center gap-2 rounded-md bg-brand px-3 text-sm font-semibold text-brand-foreground transition-colors hover:bg-brand-hover"
        onClick={() => openRegisterGate(guestRegisterReturnPath(pathname || `/u/${username}`))}
        type="button"
      >
        <UserPlus className="h-4 w-4" />
        フォローする
      </button>
    )
  }

  if (relation?.status === "self") return null

  if (relation?.status === "following") {
    return (
      <div>
        <button
          className="inline-flex h-9 items-center gap-2 rounded-md border border-border-default px-3 text-sm font-semibold text-text-secondary transition-colors hover:bg-hover hover:text-text-primary disabled:opacity-50"
          disabled={busy}
          onClick={async () => {
            const followeeId = relation.followee_id
            if (!followeeId) return
            const confirmed = await confirmRemove({
              title: `@${username} さんのフォローを解除しますか？`,
              description: "解除後も、相手の公開プロフィールは引き続き確認できます。",
              confirmLabel: "解除する",
            })
            if (!confirmed) return
            setBusy(true)
            setError(null)
            deleteFollow(followeeId)
              .then(() => setRelation({ status: "none", peer: relation.peer }))
              .catch((err: unknown) => {
                setError(err instanceof ApiException ? err.error.message : "フォロー解除に失敗しました")
              })
              .finally(() => setBusy(false))
          }}
          type="button"
        >
          <UserMinus className="h-4 w-4" />
          {busy ? "処理中…" : "フォロー中"}
        </button>
        {error && <p className="mt-2 text-xs text-status-failed">{error}</p>}
      </div>
    )
  }

  return (
    <div>
      <button
        className="inline-flex h-9 items-center gap-2 rounded-md bg-brand px-3 text-sm font-semibold text-brand-foreground transition-colors hover:bg-brand-hover disabled:opacity-50"
        disabled={busy || relationLoading || (!publicId && !username)}
        onClick={() => {
          setBusy(true)
          setError(null)
          createFollow(publicId ? { public_id: publicId } : { username })
            .then((follow) => {
              setRelation({
                status: "following",
                followee_id: follow.user.id,
                peer: {
                  username: follow.user.username,
                  public_id: follow.user.public_id,
                  initials: follow.user.initials,
                },
              })
            })
            .catch((err: unknown) => {
              setError(err instanceof ApiException ? err.error.message : "フォローできませんでした")
            })
            .finally(() => setBusy(false))
        }}
        type="button"
      >
        <UserPlus className="h-4 w-4" />
        {relationLoading ? "確認中…" : busy ? "処理中…" : "フォローする"}
      </button>
      {error && <p className="mt-2 text-xs text-status-failed">{error}</p>}
    </div>
  )
}
