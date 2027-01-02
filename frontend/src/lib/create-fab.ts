export type CreateFabActionId = "memo" | "event" | "meet"

export type CreateFabAction = {
  href: string | null
  id: CreateFabActionId
  label: string
}

export const CREATE_FAB_ACTIONS: CreateFabAction[] = [
  { id: "memo", label: "メモ", href: null },
  { id: "event", label: "予定を作成", href: "/calendar/events/new" },
]

export function calendarFabActions(day: string): CreateFabAction[] {
  const date = encodeURIComponent(day)
  return [
    { id: "event", label: "予定を追加", href: `/calendar/events/new?date=${date}` },
    { id: "meet", label: "Meet調整", href: `/calendar/meet/new?date=${date}` },
  ]
}

const FOCUSED_ROUTE_PATTERNS = [
  /^\/share\/?$/,
  /^\/settings(?:\/|$)/,
  /^\/me\/edit(?:\/|$)/,
  /^\/me\/settings(?:\/|$)/,
  /^\/memos\/new(?:\/|$)/,
  /^\/tasks\/new(?:\/|$)/,
  /^\/tasks\/[^/]+\/edit(?:\/|$)/,
  /^\/channels\/new(?:\/|$)/,
  /^\/channels\/[^/]+\/edit(?:\/|$)/,
  /^\/channels\/[^/]+\/focus\/?$/,
  /^\/documents\/new(?:\/|$)/,
  /^\/documents\/[^/]+(?:\/|$)/,
  /^\/posts\/new(?:\/|$)/,
  /^\/posts\/[^/]+\/edit(?:\/|$)/,
  /^\/projects\/[^/]+\/new(?:\/|$)/,
  /^\/projects\/[^/]+\/board(?:\/|$)/,
  /^\/calendar\/(?:events|meet)\/new(?:\/|$)/,
]

export function shouldShowCreateFab(pathname: string, search = "", isDesktop = false): boolean {
  if (FOCUSED_ROUTE_PATTERNS.some((pattern) => pattern.test(pathname))) return false

  const searchParams = new URLSearchParams(search)
  const projectView = searchParams.get("view")
  if (pathname === "/projects" && projectView === "create") return false
  if (/^\/projects\/[^/]+$/.test(pathname) && (!isDesktop || projectView === "board" || projectView === "overview")) return false

  return true
}

export type CreateFabMascotPose = "idle" | "wave" | "blink"

export function createFabMascotPose(open: boolean, blinking = false): CreateFabMascotPose {
  if (open) return "wave"
  if (blinking) return "blink"
  return "idle"
}

export function createFabMascotSrc(pose: CreateFabMascotPose) {
  if (pose === "wave") return "/brand/mascot-wave.webp"
  if (pose === "blink") return "/brand/mascot-blink.webp"
  return "/brand/mascot-idle.webp"
}

/** Bot requests remain reachable in working views where quick creation is hidden. */
export function shouldShowBotRequestMascot(pathname: string, search = ""): boolean {
  if (shouldShowCreateFab(pathname, search, true)) return true
  return /^\/(?:projects\/[1-9][0-9]*(?:\/board)?|documents\/[1-9][0-9]*|calendar|journal)\/?$/.test(pathname)
}

export function projectIdForMascot(pathname: string): string | null {
  return pathname.match(/^\/projects\/([1-9][0-9]*)(?:\/board)?\/?$/)?.[1] ?? null
}
