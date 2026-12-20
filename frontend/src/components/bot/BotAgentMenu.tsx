"use client"

import { useEffect, useRef } from "react"
import { Check } from "lucide-react"

export type BotAgentPickerControl = { id: string; open: boolean; onOpenChange: (open: boolean) => void; onAvailable: (available: boolean) => void }

export function BotAgentMenu({ control, choices, selectedId, disabled, onSelect }: { control: BotAgentPickerControl; choices: { id: string; label: string }[]; selectedId: string; disabled: boolean; onSelect: (id: string) => void }) {
  const menu = useRef<HTMLDivElement>(null)
  const { onAvailable } = control
  useEffect(() => {
    onAvailable(true)
    return () => onAvailable(false)
  }, [onAvailable])
  useEffect(() => {
    if (control.open) {
      menu.current?.scrollIntoView?.({ block: "nearest" })
      const selected = (menu.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]') ?? menu.current?.querySelector<HTMLButtonElement>('[role="option"]'))
      selected?.focus()
    }
  }, [control.open])
  function close() {
    control.onOpenChange(false)
    document.querySelector<HTMLButtonElement>(`button[aria-controls="${control.id}"]`)?.focus()
  }
  return <div id={control.id} hidden={!control.open} className="rounded-xl border border-brand/40 bg-card p-3" ref={menu}>
    <div className="flex items-center justify-between gap-2"><p className="text-sm font-semibold text-text-primary">依頼するBotを選ぶ</p><button className="min-h-11 rounded-lg px-3 text-xs text-text-secondary hover:bg-hover focus-visible:outline-2 focus-visible:outline-brand" type="button" onClick={close}>選択を閉じる</button></div>
    <div role="listbox" aria-label="担当Botの候補" className="max-h-64 overflow-y-auto" onKeyDown={event => {
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(); return }
      if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return
      const options = [...(menu.current?.querySelectorAll<HTMLButtonElement>('[role="option"]:not(:disabled)') ?? [])]
      if (!options.length) return
      event.preventDefault()
      const current = options.findIndex(option => option === document.activeElement)
      const index = event.key === "Home" ? 0 : event.key === "End" ? options.length - 1 : (current + (event.key === "ArrowDown" ? 1 : -1) + options.length) % options.length
      options[index]?.focus()
    }}>
      {choices.map(choice => <button key={choice.id} type="button" role="option" aria-selected={choice.id === selectedId} disabled={disabled} onClick={() => { onSelect(choice.id); close() }} className="flex min-h-11 w-full items-center justify-between gap-2 rounded-lg px-3 py-3 text-left text-sm text-text-primary outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-brand/40 disabled:opacity-50"><span className="min-w-0 break-words">{choice.label}</span>{choice.id === selectedId && <Check aria-hidden className="h-4 w-4 shrink-0 text-brand" />}</button>)}
    </div>
  </div>
}
