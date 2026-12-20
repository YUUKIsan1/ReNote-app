import type { JournalEntry } from "@/lib/api/journal-entries"
import type { DocumentItem } from "@/types/document"

const TOKYO = "Asia/Tokyo"

export type MeActivityKind = "post" | "journal"

export type MeActivity = {
  id: string
  kind: MeActivityKind
  headline: string
  detail: string
  href: string
  at: string
}

export function tokyoDateParts(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: TOKYO,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now)

  const year = Number(parts.find((part) => part.type === "year")?.value)
  const month = Number(parts.find((part) => part.type === "month")?.value)
  const day = Number(parts.find((part) => part.type === "day")?.value)
  return { year, month, day }
}

export function currentMonthRange(now = new Date()) {
  const { year, month } = tokyoDateParts(now)
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate()
  const from = `${year}-${String(month).padStart(2, "0")}-01`
  const to = `${year}-${String(month).padStart(2, "0")}-${String(lastDay).padStart(2, "0")}`
  return { from, to }
}

export function tokyoDateKey(value: string | Date) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: TOKYO,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(value))
}

export function tokyoDateOffset(days: number, now = new Date()) {
  const key = tokyoDateKey(now)
  const [year, month, day] = key.split("-").map(Number)
  return tokyoDateKey(new Date(Date.UTC(year, month - 1, day + days, 12)))
}

export function isTokyoDateInRange(value: string, from: string, to: string) {
  const date = tokyoDateKey(value)
  return date >= from && date <= to
}

export function formatFocusDuration(seconds: number) {
  const total = Math.max(0, Math.floor(seconds))
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  if (hours === 0 && minutes === 0) return "0h"
  if (minutes === 0) return `${hours}h`
  return `${hours}h ${minutes}m`
}

export function sumHeatmapSeconds(
  cells: Array<{ date: string; seconds: number }>,
  from: string,
  to: string,
) {
  return cells
    .filter((cell) => cell.date >= from && cell.date <= to)
    .reduce((sum, cell) => sum + cell.seconds, 0)
}

export function formatActivityWhen(iso: string, now = new Date()) {
  const time = new Intl.DateTimeFormat("ja-JP", {
    timeZone: TOKYO,
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(new Date(iso))
  const date = tokyoDateKey(iso)
  const today = tokyoDateKey(now)
  const { year, month, day } = tokyoDateParts(now)
  const yesterday = tokyoDateKey(new Date(Date.UTC(year, month - 1, day - 1, 12)))

  if (date === today) return `今日 ${time}`
  if (date === yesterday) return `昨日 ${time}`

  const [, displayMonth, displayDay] = date.split("-")
  return `${Number(displayMonth)}月${Number(displayDay)}日`
}

export function journalHeadline(title: string) {
  return title.includes("レビュー") ? "週次レビューを記録しました" : "記録を残しました"
}

export function uniqueJournalDays(entries: Array<{ entry_date: string }>, from: string, to: string) {
  return new Set(
    entries.map((entry) => entry.entry_date).filter((date) => date >= from && date <= to),
  ).size
}

export function buildMeActivities(
  posts: DocumentItem[],
  entries: JournalEntry[],
  now = new Date(),
  limit = 3,
): MeActivity[] {
  const postItems = posts.flatMap((document) => {
    if (document.publication_status !== "published" || !document.published_at) return []
    const title = document.title.trim() || "無題の投稿"
    const at = document.published_at
    return [
      {
        id: `post-${document.id}`,
        kind: "post" as const,
        headline: "投稿を公開しました",
        detail: `${formatActivityWhen(at, now)} · ${title}`,
        href: document.slug ? `/p/${document.slug}?from=me` : `/posts/${document.id}/edit`,
        at,
      },
    ]
  })

  const journalItems = entries.map((entry) => {
    const title = entry.title.trim() || "記録"
    const at = entry.created_at
    return {
      id: `journal-${entry.id}`,
      kind: "journal" as const,
      headline: journalHeadline(title),
      detail: `${formatActivityWhen(at, now)} · ${title}`,
      href: `/journal?date=${entry.entry_date}`,
      at,
    }
  })

  return [...postItems, ...journalItems]
    .sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime())
    .slice(0, limit)
}
