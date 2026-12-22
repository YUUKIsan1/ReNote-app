"use client"

import { useState, type Ref } from "react"
import { RotateCcw, Sparkles } from "lucide-react"
import { appendInstruction, BOT_INSTRUCTION_LIMIT, PROMPT_SHORTCUTS } from "@/lib/bot/composer"
import { BotVoiceInput } from "./BotVoiceInput"

export function BotInstructionEditor({ id, value, disabled, inputRef, onChange, canUndo, onUndo }: { id: string; value: string; disabled: boolean; inputRef: Ref<HTMLTextAreaElement>; onChange: (value: string) => void; canUndo: boolean; onUndo: () => void }) {
  const [message, setMessage] = useState("")
  const [voiceStatus, setVoiceStatus] = useState("")
  const [stopKey, setStopKey] = useState(0)
  function append(text: string) {
    const next = appendInstruction(value, text)
    if (next === null) { setMessage("追加すると1,000文字を超えます。指示を短くしてから追加してください。"); return }
    setMessage(""); onChange(next)
  }
  return <div className="space-y-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <label htmlFor={`${id}-instruction`} className="flex items-center gap-2 text-sm font-semibold text-text-primary"><Sparkles aria-hidden className="h-4 w-4 text-brand" />AIへの指示・プロンプト</label>
      <span id={`${id}-count`} className={`text-xs tabular-nums ${value.length > BOT_INSTRUCTION_LIMIT ? "text-status-failed" : "text-text-secondary"}`}>{value.length} / {BOT_INSTRUCTION_LIMIT.toLocaleString("ja-JP")}文字</span>
    </div>
    <div className="overflow-hidden rounded-xl border border-border-default bg-card focus-within:border-brand/60 focus-within:ring-2 focus-within:ring-brand/20">
      <textarea id={`${id}-instruction`} aria-label="AIへの指示・プロンプト" aria-describedby={`${id}-count`} aria-invalid={value.length > BOT_INSTRUCTION_LIMIT} ref={inputRef} className="block min-h-40 w-full resize-y bg-transparent p-4 text-base leading-7 text-text-primary outline-none disabled:opacity-50" placeholder="この対象について、何を依頼しますか？" required disabled={disabled} value={value} onChange={event => { setMessage(""); onChange(event.target.value) }} />
      <div className="flex items-start justify-between gap-2 border-t border-border-default px-3">
        <div className="flex items-start">
          <BotVoiceInput disabled={disabled} stopKey={stopKey} onTranscript={append} onStatus={setVoiceStatus} />
          <button type="button" aria-label="直前の入力を元に戻す" title="直前の入力を元に戻す" className="grid h-11 w-11 place-items-center rounded-lg text-text-secondary outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-brand/40 disabled:opacity-50" disabled={disabled || !canUndo} onClick={() => { setStopKey(current => current + 1); onUndo() }}><RotateCcw aria-hidden className="h-4 w-4" /></button>
        </div>
        <button type="button" className="min-h-11 rounded-lg px-2 text-xs text-text-secondary outline-none hover:text-text-primary focus-visible:ring-2 focus-visible:ring-brand/40 disabled:opacity-50" disabled={disabled || !value} onClick={() => { setStopKey(current => current + 1); setMessage(""); setVoiceStatus(""); onChange("") }}>クリア</button>
      </div>
    </div>
    <div className="flex flex-wrap gap-2">{PROMPT_SHORTCUTS.map(item => <button key={item.label} className="min-h-11 rounded-full border border-border-default bg-card px-3 py-2 text-xs text-text-secondary outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-brand/40 disabled:opacity-50" disabled={disabled} type="button" onClick={() => append(item.text)}>{item.label}</button>)}</div>
    {voiceStatus && <p role="status" className="text-xs leading-5 text-text-secondary">{voiceStatus}</p>}
    {message && <p role="alert" className="text-xs leading-5 text-status-failed">{message}</p>}
    {value.length > BOT_INSTRUCTION_LIMIT && <p role="alert" className="text-sm leading-6 text-status-failed">資料のリンクを含めて1,000文字以内にしてください。</p>}
  </div>
}
