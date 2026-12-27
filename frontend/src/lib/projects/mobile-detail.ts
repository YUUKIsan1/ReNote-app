type ScheduledTask = { id: string; status: string; scheduled_at: string | null }
const scheduledTime = (task: ScheduledTask) => task.scheduled_at ? Date.parse(task.scheduled_at) : NaN
const dayNumber = (date: Date) => Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86_400_000

export function nearestProjectDeadline(tasks: ScheduledTask[], now = new Date()): { at: string; label: string } | null {
  const next = tasks.filter((task) => task.status !== "approved" && Number.isFinite(scheduledTime(task)))
    .sort((a, b) => scheduledTime(a) - scheduledTime(b))[0]
  return projectDeadline(next?.scheduled_at ?? null, now)
}

export function projectDeadline(at: string | null, now = new Date()) {
  if (!at || !Number.isFinite(Date.parse(at))) return null
  const days = dayNumber(new Date(at)) - dayNumber(now)
  return { at, label: days > 0 ? `あと${days}日` : days < 0 ? `${-days}日超過` : "今日" }
}

export function nextProjectTask<T extends ScheduledTask>(tasks: T[]): T | null {
  const started = (task: ScheduledTask) => task.status === "in_progress" || task.status === "revising" ? 0 : 1
  const due = (task: ScheduledTask) => Number.isFinite(scheduledTime(task)) ? scheduledTime(task) : Infinity
  return tasks.filter((task) => task.status !== "approved").sort((a, b) => started(a) - started(b) || due(a) - due(b))[0] ?? null
}

export function safeProjectReference(value: string | null | undefined): string | null {
  if (!value) return null
  try {
    const url = new URL(value.trim())
    return ["http:", "https:"].includes(url.protocol) && !url.username && !url.password ? url.href : null
  } catch { return null }
}

export function projectReferenceLinks(tasks: { title: string; external_url?: string | null }[]): { title: string; href: string }[] {
  const links = new Map<string, { title: string; href: string }>()
  for (const task of tasks) {
    const href = safeProjectReference(task.external_url)
    if (href && !links.has(href)) links.set(href, { title: task.title, href })
  }
  return [...links.values()]
}
