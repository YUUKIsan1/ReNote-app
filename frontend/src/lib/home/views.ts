import { isPostsEnabled } from "../launch-flags.ts"

export const HOME_VIEW_TYPES = ["today", "focus", "project", "channel", "learn"] as const
export const ADDABLE_VIEW_TYPES = ["focus", "project", "channel", "learn"] as const

export type HomeViewType = (typeof HOME_VIEW_TYPES)[number]
export type TodaySource = "scheduled_today" | "chosen_today" | "overdue" | "in_progress"
export type TaskPeriod = "today" | "week"

export interface HomeViewDefinition {
  type: HomeViewType
  title: string
  tabLabel: string
  description: string
  confirm: string
}

export interface HomeView {
  id: string
  type: HomeViewType
  label: string
  previews: HomeViewType[]
  todayLimit: number
  todaySources: TodaySource[]
  chosenTaskIds: string[]
  taskPeriod: TaskPeriod
  selectedProjectId: string | null
}

export interface HomeViewConfig {
  activeViewId: string
  views: HomeView[]
}

export const HOME_VIEW_STORAGE_KEY = "renote.home.views.v2"
export const DEFAULT_TODAY_LIMIT = 5
export const DEFAULT_TODAY_SOURCES: TodaySource[] = [
  "scheduled_today",
  "chosen_today",
  "overdue",
  "in_progress",
]

export const HOME_VIEW_CATALOG: Record<HomeViewType, HomeViewDefinition> = {
  today: {
    type: "today",
    title: "今日を整える",
    tabLabel: "今日",
    description: "今日やるべきタスクを、プロジェクト横断で確認します。",
    confirm: "「今日」を基準タブとして置きます。追加後も削除できません。",
  },
  focus: {
    type: "focus",
    title: "集中する",
    tabLabel: "Focus",
    description: "Focusの開始・進行中の集中を確認",
    confirm: "Focusの開始と、いまの集中だけを見ます。",
  },
  project: {
    type: "project",
    title: "プロジェクトを進める",
    tabLabel: "プロジェクト",
    description: "選んだプロジェクトのタスクから始める",
    confirm: "選んだプロジェクトのタスクから始めるビューになります。プロジェクト自体は削除されません。",
  },
  channel: {
    type: "channel",
    title: "仲間と取り組む",
    tabLabel: "Channel",
    description: "Channelの集中状態からFocusを始める",
    confirm: "Channelの集中状態からFocusを始めます。参加そのものは変わりません。",
  },
  learn: {
    type: "learn",
    title: "学びを形にする",
    tabLabel: "学び",
    get description() {
      return isPostsEnabled() ? "Journalと投稿を見返す" : "Journalを見返す"
    },
    get confirm() {
      return isPostsEnabled() ? "Journalと投稿を見返す入口を置きます。下書きは削除されません。" : "Journalを見返す入口を置きます。"
    },
  },
}

export const TODAY_SOURCE_OPTIONS: { id: TodaySource; label: string }[] = [
  { id: "scheduled_today", label: "期限・予定が今日のタスク" },
  { id: "chosen_today", label: "今日やると選んだタスク" },
  { id: "overdue", label: "期限超過の未完了タスク" },
  { id: "in_progress", label: "進行中のタスク" },
]

export function isHomeViewType(value: unknown): value is HomeViewType {
  return typeof value === "string" && HOME_VIEW_TYPES.includes(value as HomeViewType)
}

export function isTodaySource(value: unknown): value is TodaySource {
  return (
    value === "scheduled_today" ||
    value === "chosen_today" ||
    value === "overdue" ||
    value === "in_progress"
  )
}

export function isTaskPeriod(value: unknown): value is TaskPeriod {
  return value === "today" || value === "week"
}

export function createHomeView(type: HomeViewType): HomeView {
  const definition = HOME_VIEW_CATALOG[type]

  return {
    id: type === "today" ? "today" : `view-${type}`,
    type,
    label: definition.tabLabel,
    previews: [type],
    todayLimit: DEFAULT_TODAY_LIMIT,
    todaySources: [...DEFAULT_TODAY_SOURCES],
    chosenTaskIds: [],
    taskPeriod: "today",
    selectedProjectId: null,
  }
}

export function canDeleteHomeView(view: HomeView): boolean {
  return view.type !== "today"
}

export function sortHomeViews(views: HomeView[]): HomeView[] {
  return [...views].sort((left, right) => {
    if (left.type === "today" && right.type !== "today") return -1
    if (right.type === "today" && left.type !== "today") return 1
    return 0
  })
}

export function ensureTodayView(views: HomeView[]): HomeView[] {
  if (views.some((view) => view.type === "today")) return sortHomeViews(views)
  return sortHomeViews([createHomeView("today"), ...views])
}

export function addHomeView(views: HomeView[], type: HomeViewType): HomeView[] {
  const next = ensureTodayView(views)
  if (type === "today" || next.some((view) => view.type === type)) return next
  return sortHomeViews([...next, createHomeView(type)])
}

export function removeHomeView(views: HomeView[], viewId: string): HomeView[] {
  return views.filter((view) => view.id !== viewId || view.type === "today")
}

export function moveHomeView(views: HomeView[], viewId: string, direction: -1 | 1): HomeView[] {
  const custom = views.filter((view) => view.type !== "today")
  const today = views.filter((view) => view.type === "today")
  const from = custom.findIndex((view) => view.id === viewId)
  const to = from + direction
  if (from < 0 || to < 0 || to >= custom.length) return views

  const next = [...custom]
  const [moved] = next.splice(from, 1)
  next.splice(to, 0, moved)
  return [...today, ...next]
}

function clampTodayLimit(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return DEFAULT_TODAY_LIMIT
  return Math.min(5, Math.max(1, Math.round(value)))
}

function parseTodaySources(value: unknown): TodaySource[] {
  if (!Array.isArray(value)) return [...DEFAULT_TODAY_SOURCES]
  const sources = value.filter(isTodaySource)
  return sources.length > 0 ? sources : [...DEFAULT_TODAY_SOURCES]
}

function parseChosenTaskIds(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.filter((item): item is string => typeof item === "string" && item.length > 0).slice(0, DEFAULT_TODAY_LIMIT)
}

function parseSelectedProjectId(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null
}

export function catalogViewTypes(addedTypes: HomeViewType[]): HomeViewType[] {
  const added = new Set(addedTypes)
  const types: HomeViewType[] = added.has("today") ? [] : ["today"]
  return [...types, ...ADDABLE_VIEW_TYPES]
}

function isStoredHomeView(value: unknown): value is HomeView {
  if (!value || typeof value !== "object") return false

  const view = value as Record<string, unknown>
  if (typeof view.id !== "string" || view.id.length === 0) return false
  if (!isHomeViewType(view.type)) return false
  if (typeof view.label !== "string") return false
  if (!Array.isArray(view.previews) || !view.previews.every(isHomeViewType)) return false

  return true
}

export function parseHomeViewConfig(value: unknown): HomeViewConfig | null {
  if (!value || typeof value !== "object") return null

  const candidate = value as Record<string, unknown>
  if (!Array.isArray(candidate.views)) return null

  const views = sortHomeViews(
    candidate.views.filter(isStoredHomeView).map((view) => ({
      ...createHomeView(view.type),
      ...view,
      label: view.label.trim() || HOME_VIEW_CATALOG[view.type].tabLabel,
      previews: [view.type],
      todayLimit: clampTodayLimit(view.todayLimit),
      todaySources: parseTodaySources(view.todaySources),
      chosenTaskIds: parseChosenTaskIds(view.chosenTaskIds),
      taskPeriod: isTaskPeriod(view.taskPeriod) ? view.taskPeriod : "today",
      selectedProjectId: parseSelectedProjectId(view.selectedProjectId),
    })),
  )

  if (views.length === 0) return null

  const activeViewId =
    typeof candidate.activeViewId === "string" && views.some((view) => view.id === candidate.activeViewId)
      ? candidate.activeViewId
      : views[0].id

  return { activeViewId, views }
}

export function readHomeViewConfig(): HomeViewConfig | null {
  const raw = window.localStorage.getItem(HOME_VIEW_STORAGE_KEY)
  if (!raw) return null

  try {
    return parseHomeViewConfig(JSON.parse(raw))
  } catch {
    return null
  }
}

export function writeHomeViewConfig(config: HomeViewConfig): void {
  window.localStorage.setItem(
    HOME_VIEW_STORAGE_KEY,
    JSON.stringify({
      activeViewId: config.activeViewId,
      views: config.views,
    }),
  )
}

export function emptyHomeViewConfig(): HomeViewConfig {
  return { activeViewId: "", views: [] }
}
