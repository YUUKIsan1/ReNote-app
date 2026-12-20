export const QUICK_MEMO_SHORTCUT_STORAGE_KEY = "renote.quick-memo-shortcut.v1"
export const QUICK_MEMO_SHORTCUT_CHANGED_EVENT = "renote:quick-memo-shortcut-changed"

export type QuickMemoShortcut = "mod-shift-m" | "mod-shift-n"

export const DEFAULT_QUICK_MEMO_SHORTCUT: QuickMemoShortcut = "mod-shift-m"

export const QUICK_MEMO_SHORTCUT_OPTIONS: Array<{
  value: QuickMemoShortcut
  macLabel: string
  otherLabel: string
}> = [
  { value: "mod-shift-m", macLabel: "⌘⇧M", otherLabel: "Ctrl+Shift+M" },
  { value: "mod-shift-n", macLabel: "⌘⇧N", otherLabel: "Ctrl+Shift+N" },
]

export function isQuickMemoShortcut(value: unknown): value is QuickMemoShortcut {
  return value === "mod-shift-m" || value === "mod-shift-n"
}

export function readQuickMemoShortcut(): QuickMemoShortcut {
  if (typeof window === "undefined") return DEFAULT_QUICK_MEMO_SHORTCUT
  const stored = window.localStorage.getItem(QUICK_MEMO_SHORTCUT_STORAGE_KEY)
  return isQuickMemoShortcut(stored) ? stored : DEFAULT_QUICK_MEMO_SHORTCUT
}

export function quickMemoShortcutLabel(shortcut: QuickMemoShortcut, isMac: boolean): string {
  const option = QUICK_MEMO_SHORTCUT_OPTIONS.find((item) => item.value === shortcut)
    ?? QUICK_MEMO_SHORTCUT_OPTIONS[0]
  return isMac ? option.macLabel : option.otherLabel
}

export function matchesQuickMemoShortcut(event: KeyboardEvent, shortcut: QuickMemoShortcut): boolean {
  if (!(event.metaKey || event.ctrlKey) || !event.shiftKey || event.altKey) return false
  return event.key.toLowerCase() === (shortcut === "mod-shift-n" ? "n" : "m")
}
