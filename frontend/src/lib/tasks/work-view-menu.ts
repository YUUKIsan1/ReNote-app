export type WorkView = "list" | "story" | "board" | "timeline" | "calendar"

export const WORK_VIEW_LABEL: Record<WorkView, string> = {
  list: "一覧",
  story: "ストーリー",
  board: "ボード",
  timeline: "タイムライン",
  calendar: "カレンダー",
}

export function workViewMenuItems(input: {
  listHref: string
  boardHref: string
  timelineHref?: string
  storyHref?: string
  calendarHref?: string
}): { id: WorkView; href: string; label: string }[] {
  return [
    { id: "list", href: input.listHref, label: WORK_VIEW_LABEL.list },
    ...(input.storyHref ? [{ id: "story" as const, href: input.storyHref, label: WORK_VIEW_LABEL.story }] : []),
    { id: "board", href: input.boardHref, label: WORK_VIEW_LABEL.board },
    ...(input.timelineHref
      ? [{ id: "timeline" as const, href: input.timelineHref, label: WORK_VIEW_LABEL.timeline }]
      : []),
    ...(input.calendarHref
      ? [{ id: "calendar" as const, href: input.calendarHref, label: WORK_VIEW_LABEL.calendar }]
      : []),
  ]
}
