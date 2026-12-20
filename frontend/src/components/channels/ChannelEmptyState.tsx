import Link from "next/link"
import { Plus } from "lucide-react"

export function ChannelEmptyState() {
  return (
    <div className="rounded-2xl bg-card px-5 py-10 text-center">
      <h2 className="text-base font-semibold text-text-primary">Channelはまだありません</h2>
      <p className="mt-2 text-sm leading-6 text-text-muted">
        会話の場ではなく、目標を宣言して集中するための場所です。
      </p>
      <Link
        className="mt-5 inline-flex h-11 items-center gap-1.5 rounded-2xl bg-brand px-4 text-sm font-semibold text-brand-foreground transition-colors hover:bg-brand-hover"
        href="/channels/new"
      >
        <Plus className="h-4 w-4" />
        作る
      </Link>
    </div>
  )
}
