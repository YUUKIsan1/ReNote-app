"use client"

import { useState } from "react"
import { ActionLabel } from "@/components/common/ActionFeedback"

export function FocusLine({ value, onChange, completion = false }: {
  value: string
  onChange: (text: string) => void
  completion?: boolean
}) {
  const length = [...value.trim()].length
  return (
    <label className="block text-sm text-text-primary">
      {completion ? "完了メモ（任意・1行）" : "今からやること（任意・60文字まで）"}
      <input
        className="mt-2 min-h-11 w-full min-w-0 rounded-lg border border-border-default bg-primary px-3 text-base outline-none placeholder:text-text-muted focus:border-brand"
        value={value}
        aria-invalid={length > 60}
        onChange={event => onChange(event.target.value)}
        placeholder={completion ? "例：第1章を読み終えた" : "例：本を1章読む"}
      />
      <span className="mt-1.5 flex flex-wrap justify-between gap-1 text-xs leading-5 text-text-muted">
        <span>{completion ? "メンバーのタイムラインに残ります" : "宣言はこのChannelのメンバーに表示されます"}</span>
        {length > 60 ? <span role="alert" className="text-status-failed">60文字以内にしてください（{length}文字）</span> : <span>{length}/60</span>}
      </span>
    </label>
  )
}

export function FocusCompletion({ saving, error, onCancel, onFinish, startBreak = false }: {
  saving: boolean
  error: string | null
  onCancel: () => void
  onFinish: (note: string) => void
  startBreak?: boolean
}) {
  const [note, setNote] = useState("")
  const invalid = [...note.trim()].length > 60
  return (
    <form className="w-full space-y-4" onSubmit={event => {
      event.preventDefault()
      if (!invalid && !saving) onFinish(note.trim())
    }}>
      <h2 className="text-base font-semibold text-text-primary">集中おつかれさまでした</h2>
      <FocusLine completion value={note} onChange={setNote} />
      {error && <p role="alert" className="text-sm text-status-failed">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <button type="button" className="action-secondary min-h-11" disabled={saving} onClick={onCancel}>キャンセル</button>
        <button type="submit" className="action-primary min-h-11 flex-1" disabled={saving || invalid}>
          <ActionLabel busy={saving} pendingText="保存中…">{startBreak ? "休憩を始める" : "完了する"}</ActionLabel>
        </button>
      </div>
    </form>
  )
}
