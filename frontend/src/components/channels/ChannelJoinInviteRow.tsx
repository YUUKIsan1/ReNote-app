"use client"

import { useState } from "react"
import { useRouter } from "next/navigation"
import { Link2 } from "lucide-react"
import { channelInvitePath, parseChannelInviteToken } from "@/lib/channels/invite"

export function ChannelJoinInviteRow() {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [value, setValue] = useState("")
  const [error, setError] = useState<string | null>(null)

  function openInvite() {
    const token = parseChannelInviteToken(value)
    if (!token) {
      setError("招待リンクを確認してください")
      return
    }
    router.push(channelInvitePath(token))
  }

  return (
    <div className="mt-3 rounded-2xl bg-card px-4 py-4">
      <button
        aria-expanded={open}
        className="flex w-full items-center gap-3 text-left"
        onClick={() => setOpen((current) => !current)}
        type="button"
      >
        <Link2 aria-hidden className="h-4 w-4 shrink-0 text-text-muted" />
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-semibold text-text-primary">招待リンクで参加</span>
          <span className="mt-1 block text-xs leading-5 text-text-muted">
            招待されたリンクを開くか、ここに貼ると参加できます。
          </span>
        </span>
      </button>
      {open ? (
        <form
          className="mt-3 flex flex-col gap-2"
          onSubmit={(event) => {
            event.preventDefault()
            openInvite()
          }}
        >
          <input
            autoComplete="off"
            className="h-11 rounded-xl bg-hover px-3 text-sm text-text-primary outline-none placeholder:text-text-muted focus:ring-2 focus:ring-brand/40"
            onChange={(event) => {
              setValue(event.target.value)
              setError(null)
            }}
            placeholder="招待リンクを貼る"
            value={value}
          />
          {error ? <p className="text-xs text-status-failed">{error}</p> : null}
          <button
            className="inline-flex h-10 items-center justify-center rounded-xl bg-brand text-sm font-semibold text-brand-foreground"
            type="submit"
          >
            リンクを開く
          </button>
        </form>
      ) : null}
    </div>
  )
}
