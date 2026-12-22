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
        className="action-primary mt-5"
        href="/channels/new"
      >
        <Plus className="h-4 w-4" />
        作る
      </Link>
    </div>
  )
}
