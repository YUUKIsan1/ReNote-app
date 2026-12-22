import { RouteLoadingSkeleton } from "./RouteLoadingSkeleton"

export function PageLoading({ label = "読み込み中…" }: { label?: string }) {
  return <RouteLoadingSkeleton label={label} />
}
