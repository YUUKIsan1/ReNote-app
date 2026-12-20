"use client"

import { useState } from "react"
import { Keyboard, StickyNote } from "lucide-react"
import { QUICK_MEMO_SHORTCUT_CHANGED_EVENT, QUICK_MEMO_SHORTCUT_OPTIONS, QUICK_MEMO_SHORTCUT_STORAGE_KEY, readQuickMemoShortcut, type QuickMemoShortcut } from "@/lib/quick-memo-shortcut"

export function QuickMemoShortcutSettings() {
  const [shortcut, setShortcut] = useState<QuickMemoShortcut>(() => readQuickMemoShortcut())
  const handleChange = (nextShortcut: QuickMemoShortcut) => {
    setShortcut(nextShortcut)
    window.localStorage.setItem(QUICK_MEMO_SHORTCUT_STORAGE_KEY, nextShortcut)
    window.dispatchEvent(new Event(QUICK_MEMO_SHORTCUT_CHANGED_EVENT))
  }
  return (
    <section className="scroll-mt-28 rounded-md border border-border-default bg-card p-4" id="settings-quick-memo">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-center gap-2">
          <StickyNote aria-hidden className="h-4 w-4 text-brand" />
          <div><h2 className="text-sm font-semibold text-text-primary">クイックメモ</h2><p className="mt-1 text-xs leading-5 text-text-muted">この端末で、どの作業画面からでもすぐにメモを開けます。</p></div>
        </div>
        <span className="inline-flex items-center gap-1.5 rounded-md bg-secondary px-2.5 py-1.5 text-xs font-semibold text-text-secondary"><Keyboard aria-hidden className="h-3.5 w-3.5" />{shortcut === "mod-shift-n" ? "⌘⇧N / Ctrl+Shift+N" : "⌘⇧M / Ctrl+Shift+M"}</span>
      </div>
      <label className="mt-4 block max-w-sm">
        <span className="text-xs font-semibold text-text-muted">呼び出しショートカット</span>
        <select className="mt-2 h-10 w-full rounded-md border border-border-default bg-primary px-3 text-sm text-text-primary outline-none transition-colors focus:border-brand" onChange={(event) => handleChange(event.target.value as QuickMemoShortcut)} value={shortcut}>
          {QUICK_MEMO_SHORTCUT_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.macLabel} / {option.otherLabel}</option>)}
        </select>
      </label>
      {shortcut === "mod-shift-n" && (
        <p className="mt-3 max-w-xl text-xs leading-5 text-text-muted">
          ⌘⇧N / Ctrl+Shift+N は、ブラウザの新規ウィンドウやシークレットウィンドウのショートカットと競合する場合があります。その場合は ⌘⇧M / Ctrl+Shift+M を使用してください。
        </p>
      )}
    </section>
  )
}
