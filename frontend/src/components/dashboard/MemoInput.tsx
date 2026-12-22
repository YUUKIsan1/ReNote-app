"use client"

import { ActionLabel } from "@/components/common/ActionFeedback"
import { useState } from "react"
import { ChevronDown, Send } from "lucide-react"
import { storeMemo } from "@/lib/api/dashboard"
import { QueuedOfflineError } from "@/lib/pwa/outbox"

interface Props {
  compact?: boolean
}

export function MemoInput({ compact }: Props) {
  const [text, setText] = useState("")
  const [submitting, setSubmitting] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [queuedNotice, setQueuedNotice] = useState<string | null>(null)

  const handleSubmit = async () => {
    const memoText = text.trim()
    if (!memoText || submitting) return
    setSubmitting(true)
    setSaveError(null)
    setQueuedNotice(null)
    // Only drop the input that was actually sent: text typed while this save
    // was in flight belongs to the next memo and must be kept.
    const clearSentText = () => setText((current) => (current.trim() === memoText ? "" : current))
    try {
      await storeMemo(memoText)
      clearSentText()
    } catch (error) {
      if (error instanceof QueuedOfflineError) {
        clearSentText()
        setQueuedNotice("オフラインのため送信待ちにしました。オンライン復帰時に送信します")
      } else {
        console.error("[memo-input] failed to save", error)
        setSaveError("保存できませんでした。ネットワークを確認して、もう一度お試しください。")
      }
    } finally {
      setSubmitting(false)
    }
  }

  const textarea = (
    <textarea
      value={text}
      onChange={(e) => setText(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
          e.preventDefault()
          void handleSubmit()
        }
      }}
      className="w-full resize-none rounded-xl border border-border-default bg-[#0e110f] p-4 text-sm leading-6 text-text-primary placeholder:text-text-muted caret-brand outline-none transition-colors focus:border-brand/55 focus:ring-2 focus:ring-brand/15"
      placeholder="雑で大丈夫です。いま頭にある作業や公開案を書く"
      rows={compact ? 2 : 3}
    />
  )

  const submitBtn = (
    <button
      aria-busy={submitting}
      onClick={() => void handleSubmit()}
      disabled={!text.trim() || submitting}
      type="button"
      className="action-primary"
    >
      <ActionLabel busy={submitting} pendingText="保存中…" icon={<Send className="h-4 w-4" />}>メモを保存</ActionLabel>
    </button>
  )

  const notices = (
    <>
      {saveError && (
        <p className="mt-2 text-sm text-status-failed" role="alert">
          {saveError}
        </p>
      )}
      {queuedNotice && (
        <p className="mt-2 text-sm text-text-secondary" role="status">
          {queuedNotice}
        </p>
      )}
    </>
  )

  if (compact) {
    return (
      <div>
        {textarea}
        {notices}
        <div className="mt-3 flex justify-end">{submitBtn}</div>
      </div>
    )
  }

  return (
    <div className="app-surface relative overflow-hidden rounded-2xl p-4 transition-colors duration-200 hover:border-[#3a463e] sm:p-5">
      <div className="pointer-events-none absolute inset-x-0 top-0 h-12 bg-gradient-to-b from-white/[0.02] to-transparent" />
      <div className="relative">
        {textarea}
        {notices}
        <div className="mt-3 flex flex-col-reverse gap-3 sm:flex-row sm:items-center sm:justify-between">
          <button
            type="button"
            className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm text-text-secondary transition-colors hover:bg-hover cursor-pointer"
          >
            保存先: inbox
            <ChevronDown className="h-3.5 w-3.5" />
          </button>
          {submitBtn}
        </div>
      </div>
    </div>
  )
}
