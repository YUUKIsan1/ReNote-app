"use client"

import Link from "next/link"
import { ChevronLeft, Plus } from "lucide-react"
import { useGuestGate } from "@/lib/auth/guest-gate"

export type PostsWorkspaceView = "feed" | "drafts"

const createButtonClass =
  "inline-flex h-10 shrink-0 items-center justify-center gap-1.5 rounded-lg bg-brand px-3 text-sm font-semibold text-brand-foreground transition-colors hover:bg-brand-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"

export function PostsWorkspaceHeader({
  view,
  backHref,
}: {
  view: PostsWorkspaceView
  backHref?: string
}) {
  const { isGuest, openRegisterGate } = useGuestGate()

  return (
    <header className="flex flex-col gap-3 border-b border-border-default pb-4 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex min-w-0 items-center gap-3">
        {backHref ? (
          <Link
            aria-label="投稿作成へ戻る"
            className="grid h-10 w-10 shrink-0 place-items-center rounded-md border border-border-default text-text-secondary transition-colors hover:bg-hover hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
            href={backHref}
          >
            <ChevronLeft aria-hidden className="h-4 w-4" />
          </Link>
        ) : null}
        <div className="min-w-0">
          <h1 className="truncate text-xl font-semibold text-text-primary">投稿</h1>
          <p className="mt-1 text-sm text-text-muted">
            {view === "drafts" ? "下書きを開いて編集できます。" : "公開された投稿が新しい順に流れます。"}
          </p>
        </div>
      </div>
      {isGuest ? (
        <button
          className={`${createButtonClass} self-start`}
          onClick={() => openRegisterGate("/posts/new")}
          type="button"
        >
          <Plus className="h-4 w-4" />
          投稿を作成
        </button>
      ) : (
        <Link
          className={`${createButtonClass} self-start`}
          href="/posts/new"
        >
          <Plus className="h-4 w-4" />
          投稿を作成
        </Link>
      )}
    </header>
  )
}
