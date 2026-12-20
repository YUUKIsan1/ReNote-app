type Scrollable = Pick<HTMLElement, "scrollTop" | "scrollHeight" | "clientHeight">

/** 書く欄のスクロール位置の割合を、プレビュー側に大まかに合わせる（）。 */
export function scrollRatio(source: Scrollable) {
  const max = source.scrollHeight - source.clientHeight
  if (max <= 0) return 0
  return Math.min(1, Math.max(0, source.scrollTop / max))
}

export function syncScrollByRatio(source: Scrollable, target: Scrollable | null) {
  if (!target) return
  const max = target.scrollHeight - target.clientHeight
  target.scrollTop = max > 0 ? Math.round(max * scrollRatio(source)) : 0
}
