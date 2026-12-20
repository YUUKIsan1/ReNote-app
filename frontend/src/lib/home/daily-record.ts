import type { DashboardNotice } from "@/types/dashboard"

export type DailyRecordId = "memo" | "journal" | "focus"

export interface DailyRecordItem {
  id: DailyRecordId
  label: string
  href: string
  done: boolean
  hint: string
}

const DAILY_RECORDS: Array<{ id: DailyRecordId; label: string; href: string; doneHint: string }> = [
  { id: "memo", label: "メモ", href: "/memos", doneHint: "今日のメモを残しました" },
  { id: "journal", label: "ジャーナル", href: "/journal", doneHint: "今日のジャーナルを書きました" },
  { id: "focus", label: "Focus", href: "/me", doneHint: "今日の集中を記録しました" },
]

export function buildDailyRecord(reminders: DashboardNotice[]): DailyRecordItem[] {
  return DAILY_RECORDS.map((record) => {
    const reminder = reminders.find((item) => item.id === record.id)
    return {
      id: record.id,
      label: record.label,
      href: reminder?.href ?? record.href,
      done: !reminder,
      hint: reminder?.title ?? record.doneHint,
    }
  })
}

export function countDoneDailyRecords(items: DailyRecordItem[]): number {
  return items.filter((item) => item.done).length
}
