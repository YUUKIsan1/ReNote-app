import { isShelllessPath } from "../../app-shell-paths.ts"
import { isPublicReaderPath } from "../redirects.ts"

export const minutes = [0, 1, 5, 15] as const
export type Delay = typeof minutes[number]

export function lockablePath(path: string) {
  if (path === "/~offline") return true
  return !isShelllessPath(path) && !isPublicReaderPath(path)
    && !/^\/(?:invite|(?:project|calendar-list|channel)-invites)(?:\/|$)/.test(path)
}

export function needsLock(delay: Delay, hiddenAt: number | null, now: number) {
  return hiddenAt === null || now < hiddenAt || now - hiddenAt >= delay * 60_000
}

export const resetAttempts = { failures: 0, until: 0 }
export function failedAttempt(previous: number, now: number) {
  const failures = previous + 1
  const wait = failures % 5 === 0 ? Math.min(900, 30 * 2 ** (failures / 5 - 1)) : 0
  return { failures, until: wait ? now + wait * 1000 : 0 }
}
