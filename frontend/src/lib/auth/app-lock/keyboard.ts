// Native dialog modality blocks pointer/focus access, but window listeners can
// still receive shortcuts. Keep browser defaults (tab switching, Tab, Enter).
export function handleLockKey(event: KeyboardEvent, enter: (key: string) => void, cancel: () => void) {
  event.stopImmediatePropagation()
  if (event.isComposing) return
  if (event.key === "Escape") {
    event.preventDefault()
    cancel()
    return
  }
  if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") event.preventDefault()
    return
  }
  if (/^[0-9]$/.test(event.key) || event.key === "Backspace") {
    event.preventDefault()
    if (!event.repeat) enter(event.key)
  }
}
