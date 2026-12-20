import {
  projectSwitcherBadgeClassName,
  projectSwitcherBadges,
  type ProjectSwitcherBadgeCounts,
} from "@/lib/projects/switcher-badges"

export function ProjectSwitcherBadges({
  project,
  size = "md",
}: {
  project: ProjectSwitcherBadgeCounts
  size?: "sm" | "md"
}) {
  const badges = projectSwitcherBadges(project)
  if (badges.length === 0) return null

  const sizing =
    size === "sm"
      ? "gap-1 text-[10px] leading-none px-1.5 py-0.5"
      : "gap-1.5 text-[11px] leading-none px-1.5 py-0.5"

  return (
    <span aria-label="残件" className="inline-flex max-w-full flex-wrap items-center gap-1">
      {badges.map((badge) => (
        <span
          className={`inline-flex shrink-0 items-center rounded border font-semibold tabular-nums ${sizing} ${projectSwitcherBadgeClassName(badge.tone)}`}
          key={badge.key}
        >
          {badge.label} {badge.count}
        </span>
      ))}
    </span>
  )
}
