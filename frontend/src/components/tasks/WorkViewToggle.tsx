import Link from "next/link"
import { ChevronDown } from "lucide-react"
import {
  WORK_VIEW_LABEL,
  workViewMenuItems,
  type WorkView,
} from "@/lib/tasks/work-view-menu"

export type { WorkView }

export function WorkViewToggle({
  boardHref,
  calendarHref,
  label = "タスクの表示形式",
  listHref,
  storyHref,
  timelineHref,
  view,
}: {
  boardHref: string
  calendarHref?: string
  label?: string
  listHref: string
  storyHref?: string
  timelineHref?: string
  view: WorkView
}) {
  const items = workViewMenuItems({ boardHref, calendarHref, listHref, storyHref, timelineHref })

  return (
    <details key={view} className="relative shrink-0 whitespace-nowrap">
      <summary
        aria-label={label}
        className="inline-flex h-11 cursor-pointer list-none md:h-9 items-center gap-2 rounded-md border border-border-default bg-card px-3 text-sm font-medium text-text-primary transition-colors hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40 [&::-webkit-details-marker]:hidden"
      >
        {WORK_VIEW_LABEL[view]}
        <ChevronDown aria-hidden className="h-4 w-4 text-text-muted" />
      </summary>
      <div className={`absolute z-20 mt-1 min-w-[9rem] rounded-lg border border-border-default bg-card p-1 shadow-lg ${timelineHref ? "left-0 sm:left-auto sm:right-0" : "right-0"}`}>
        {items.map((item) => (
          <Link
            aria-current={view === item.id ? "page" : undefined}
            className={`flex h-11 items-center rounded-md px-3 md:h-9 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40 ${
              view === item.id
                ? "bg-sidebar-active text-text-primary"
                : "text-text-secondary hover:bg-hover hover:text-text-primary"
            }`}
            href={item.href}
            key={item.id}
          >
            {item.label}
          </Link>
        ))}
      </div>
    </details>
  )
}
