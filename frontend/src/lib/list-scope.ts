type ListScopeCountOptions = {
  displayedCount: number
  totalCount?: number | null
  maxVisible?: number | null
  unit?: string
  verb?: string
}

export function formatListScopeCount({
  displayedCount,
  totalCount,
  maxVisible,
  unit = "件",
  verb = "表示",
}: ListScopeCountOptions): string {
  const capped =
    maxVisible != null && maxVisible > 0 && displayedCount >= maxVisible
      ? `（最大${maxVisible}${unit}）`
      : ""

  if (totalCount != null && totalCount !== displayedCount) {
    return `${displayedCount}/${totalCount}${unit}を${verb}${capped}`
  }

  return `${displayedCount}${unit}${verb}${capped}`
}

type FilteredListScopeOptions = {
  matchCount: number
  poolCount: number
  poolLabel?: string
}

export function formatFilteredListScope({
  matchCount,
  poolCount,
  poolLabel = "プレビュー",
}: FilteredListScopeOptions): string {
  return `${matchCount}件一致 / ${poolLabel}${poolCount}件`
}
