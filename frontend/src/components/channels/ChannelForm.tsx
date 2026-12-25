"use client"

import { ActionLabel } from "@/components/common/ActionFeedback"
import { useState } from "react"
import type { FormEvent } from "react"
import { CHANNEL_COLORS, CHANNEL_COLOR_CLASSES, CHANNEL_COLOR_LABELS } from "@/lib/channel-colors"
import { CHANNEL_VISIBILITY_OPTIONS, channelVisibility } from "@/lib/channels/visibility"
import type { Channel, ChannelColor, ChannelFormValues, ChannelVisibility } from "@/types/channel"

export function ChannelForm({
  initialChannel,
  mode = "edit",
  onSubmit,
  submitLabel,
}: {
  initialChannel?: Channel
  mode?: "create" | "edit"
  onSubmit: (values: ChannelFormValues) => Promise<void>
  submitLabel: string
}) {
  const [name, setName] = useState(initialChannel?.name ?? "")
  const [description, setDescription] = useState(initialChannel?.description ?? "")
  const [color, setColor] = useState<ChannelColor>(initialChannel?.color ?? "indigo")
  const [visibility, setVisibility] = useState<ChannelVisibility>(channelVisibility(initialChannel?.visibility))
  const [pinned, setPinned] = useState(initialChannel?.pinned ?? true)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const isCreate = mode === "create"

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!name.trim() || submitting) return

    setSubmitting(true)
    setError(null)

    try {
      await onSubmit({
        name: name.trim(),
        description: description.trim(),
        color,
        visibility,
        pinned: isCreate ? true : pinned,
      })
    } catch (submitError) {
      console.error("[channels] failed to submit channel", submitError)
      setError("チャンネルの保存に失敗しました。名前の重複や入力内容を確認してください。")
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <form className="flex flex-1 flex-col" onSubmit={handleSubmit}>
      <label className="grid gap-2.5">
        <span className="text-sm text-text-secondary">{isCreate ? "Channel名" : "名前"}</span>
        <input
          className="h-12 rounded-2xl bg-card px-4 text-sm text-text-primary outline-none transition-colors placeholder:text-text-muted focus:ring-2 focus:ring-brand/40"
          maxLength={50}
          onChange={(event) => setName(event.target.value)}
          placeholder={isCreate ? "例：夢を叶える会" : "朝の執筆、週次レビュー"}
          value={name}
        />
      </label>

      <label className="mt-6 grid gap-2.5">
        <span className="text-sm text-text-secondary">{isCreate ? "最初の宣言" : "目的"}</span>
        <textarea
          className="min-h-[120px] resize-none rounded-2xl bg-card px-4 py-3.5 text-sm leading-6 text-text-primary outline-none transition-colors placeholder:text-text-muted focus:ring-2 focus:ring-brand/40"
          maxLength={500}
          onChange={(event) => setDescription(event.target.value)}
          placeholder={isCreate ? "例：毎日30分、事業を前に進める" : "同じ目標で集中するための場所"}
          value={description}
        />
      </label>

      <fieldset className="mt-6">
        <legend className="text-sm text-text-secondary">参加方法</legend>
        <div className="mt-2.5 grid gap-2">
          {CHANNEL_VISIBILITY_OPTIONS.map((option) => {
            const selected = visibility === option.value
            return (
              <label
                className={`flex min-h-11 cursor-pointer items-start gap-3 rounded-2xl border px-4 py-4 ${
                  selected
                    ? "border-brand bg-brand/10"
                    : "border-border-default bg-card"
                }`}
                key={option.value}
              >
                <input
                  checked={selected}
                  className="mt-1 h-4 w-4 shrink-0 accent-brand focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
                  name="channel-visibility"
                  onChange={() => setVisibility(option.value)}
                  type="radio"
                  value={option.value}
                />
                <span className="min-w-0">
                  <span className="block text-sm font-semibold text-text-primary">{option.label}</span>
                  <span className="mt-1 block text-xs leading-5 text-text-muted">{option.description}</span>
                </span>
              </label>
            )
          })}
        </div>
        <p className="mt-3 text-xs leading-5 text-text-muted">
          参加方法はあとから変更できます。
        </p>
      </fieldset>

      {isCreate ? null : (
        <>
          <div className="mt-6">
            <p className="text-sm text-text-secondary">色</p>
            <div className="mt-2 flex flex-wrap gap-2">
              {CHANNEL_COLORS.map((item) => {
                const active = color === item
                return (
                  <button
                    aria-label={CHANNEL_COLOR_LABELS[item]}
                    aria-pressed={active}
                    className={`inline-flex h-10 items-center gap-2 rounded-2xl border px-3 text-xs font-semibold transition-colors ${
                      active
                        ? "border-brand/40 bg-card text-text-primary"
                        : "border-border-default bg-card text-text-secondary hover:bg-hover"
                    }`}
                    key={item}
                    onClick={() => setColor(item)}
                    type="button"
                  >
                    <span className={`h-2.5 w-2.5 rounded-full ${CHANNEL_COLOR_CLASSES[item].dot}`} />
                    {CHANNEL_COLOR_LABELS[item]}
                  </button>
                )
              })}
            </div>
          </div>

          <label className="mt-6 flex items-center justify-between rounded-2xl bg-card px-4 py-3">
            <span>
              <span className="block text-sm font-semibold text-text-primary">一覧の上に固定する</span>
              <span className="mt-1 block text-xs text-text-muted">よく使うチャンネルだけ先に出します</span>
            </span>
            <input
              checked={pinned}
              className="h-4 w-4 accent-brand"
              onChange={(event) => setPinned(event.target.checked)}
              type="checkbox"
            />
          </label>
        </>
      )}

      {error && (
        <p className="mt-4 rounded-lg border border-status-failed/30 bg-status-failed/10 px-3 py-2 text-xs text-status-failed">
          {error}
        </p>
      )}

      <div className="mt-auto pt-8">
        <button
          aria-busy={submitting}
          className="action-primary w-full"
          disabled={!name.trim() || submitting}
          type="submit"
        >
          <ActionLabel busy={submitting} pendingText="保存中…">{submitLabel}</ActionLabel>
        </button>
      </div>
    </form>
  )
}
