"use client"

import {
  setJapaneseHolidaysVisibility,
  useJapaneseHolidaysVisibility,
} from "@/lib/holidays/visibility"

export function JapaneseHolidaysRow() {
  const holidaysVisible = useJapaneseHolidaysVisibility()

  return (
    <label className="flex cursor-pointer items-center gap-3 rounded-xl border border-border-default bg-card px-4 py-4 transition-colors hover:bg-hover">
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-bold text-text-primary">祝日を表示</span>
        <span className="mt-1 block text-xs text-text-muted">カレンダーに日本の祝日を表示する</span>
      </span>
      <input
        checked={holidaysVisible}
        className="h-4 w-4 accent-brand"
        onChange={(changeEvent) => setJapaneseHolidaysVisibility(changeEvent.target.checked)}
        type="checkbox"
      />
    </label>
  )
}
