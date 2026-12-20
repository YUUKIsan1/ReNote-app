import { StickyNote } from "lucide-react"

export function EmptyState() {
  return (
    <div className="app-surface relative overflow-hidden rounded-2xl px-5 py-14 text-center sm:px-6 sm:py-16">
      <div className="pointer-events-none absolute inset-x-0 top-0 h-24 bg-gradient-to-b from-white/[0.025] to-transparent" />
      <div className="relative">
        <div className="mx-auto inline-flex h-14 w-14 items-center justify-center rounded-full bg-brand-muted">
          <StickyNote className="h-7 w-7 text-brand" />
        </div>
        <h2 className="mt-6 text-2xl font-semibold text-text-primary">
          コックピットは静かです
        </h2>
        <p className="mt-2 text-sm text-text-secondary">
          いま頭にある作業や公開案は、右下の＋からメモとして残せます
        </p>
      </div>
    </div>
  )
}
