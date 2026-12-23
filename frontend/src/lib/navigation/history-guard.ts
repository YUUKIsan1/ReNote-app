// Single popstate gate installed when the app shell module is evaluated, i.e.
// before the Next.js App Router registers its own popstate listener during
// hydration. Same-phase listeners on window run in registration order (the
// capture flag does not reorder listeners on the target itself), so this gate
// is guaranteed to see a history traversal first and can stop it before the
// router restores another route and unmounts an editor with unsaved input.
export type PopStateGuard = (event: Event) => void

// A previous editor (including an earlier visit to the same URL) must not be
// mistaken for the active editor's restore target. Preserve Next.js state
// while giving each guard registration its own history identity.
export function createHistoryGuardEntry(state: Record<string, unknown> | null) {
  const id = crypto.randomUUID()
  return {
    state: { ...state, __renoteNavGuard: id },
    isCurrentEntry(candidate: Record<string, unknown> | null) {
      return candidate?.__renoteNavGuard === id
    },
  }
}

let activeGuard: PopStateGuard | null = null

export function setPopStateGuard(guard: PopStateGuard | null) {
  activeGuard = guard
}

export function hasPopStateGuard() {
  return activeGuard !== null
}

export function dispatchPopStateGuard(event: Event) {
  activeGuard?.(event)
}

export function installHistoryGuard(target: Pick<EventTarget, "addEventListener">) {
  target.addEventListener("popstate", dispatchPopStateGuard)
}

if (typeof window !== "undefined") {
  const flagged = window as Window & { __renoteHistoryGuardInstalled?: boolean }
  if (!flagged.__renoteHistoryGuardInstalled) {
    flagged.__renoteHistoryGuardInstalled = true
    installHistoryGuard(window)
  }
}
