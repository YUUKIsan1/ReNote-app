export function isStoredQuickMemo(memo: { status: string; is_shared?: boolean }): boolean {
  return memo.status === "stored" && !memo.is_shared
}

function startOfLocalDay(now = new Date()): Date {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate())
}

export function memoDayLabel(iso: string, now = new Date()): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return formatMemoTimestamp(iso)

  const start = startOfLocalDay(now)
  const next = new Date(start)
  next.setDate(next.getDate() + 1)
  if (date >= start && date < next) return "今日"

  const yesterday = new Date(start)
  yesterday.setDate(yesterday.getDate() - 1)
  if (date >= yesterday && date < start) return "昨日"

  return `${date.getMonth() + 1}/${date.getDate()}`
}

export function groupQuickMemos<T extends { created_at: string }>(
  memos: T[],
  now = new Date(),
): Array<{ label: string; memos: T[] }> {
  const groups: Array<{ label: string; memos: T[] }> = []

  for (const memo of memos) {
    const label = memoDayLabel(memo.created_at, now)
    const current = groups[groups.length - 1]
    if (current?.label === label) current.memos.push(memo)
    else groups.push({ label, memos: [memo] })
  }

  return groups
}

export function filterQuickMemos<T extends { memo_text: string; status: string }>(
  memos: T[],
  query: string,
): T[] {
  const stored = memos.filter(isStoredQuickMemo)
  const needle = query.trim().toLowerCase()
  if (!needle) return stored
  return stored.filter((memo) => memo.memo_text.toLowerCase().includes(needle))
}

export function formatMemoTimestamp(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  const hours = String(date.getHours()).padStart(2, "0")
  const minutes = String(date.getMinutes()).padStart(2, "0")
  return `${date.getMonth() + 1}/${date.getDate()} ${hours}:${minutes}`
}
