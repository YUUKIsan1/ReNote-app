import { useEffect } from "react"
import { setPopStateGuard } from "@/lib/navigation/history-guard"

/**
 * Leave guard for an editor inside a popup. The popup is one history entry of
 * its own (?doc=), so unlike the page editor it adds no extra entry: a leftover
 * copy would reopen the popup on Back after it was closed.
 * Links and the close button are guarded by the dialog itself.
 */
export function usePopupEditGuard(dirty: boolean) {
  useEffect(() => {
    if (!dirty) return

    function onBeforeUnload(event: BeforeUnloadEvent) {
      event.preventDefault()
    }

    const navigation = (window as Window & { navigation?: { currentEntry?: { index: number } | null } }).navigation
    const editorUrl = window.location.pathname + window.location.search
    const editorIndex = navigation?.currentEntry?.index
    let restoring = false
    function onPopState(event: Event) {
      if (window.location.pathname + window.location.search === editorUrl) {
        if (restoring) event.stopImmediatePropagation()
        restoring = false
        return
      }
      if (window.confirm("保存していない変更があります。このまま移動しますか？")) return
      event.stopImmediatePropagation()
      restoring = true
      const index = navigation?.currentEntry?.index
      if (editorIndex !== undefined && index !== undefined && editorIndex !== index) window.history.go(editorIndex - index)
      else window.history.forward()
    }

    window.addEventListener("beforeunload", onBeforeUnload)
    setPopStateGuard(onPopState)
    return () => {
      window.removeEventListener("beforeunload", onBeforeUnload)
      setPopStateGuard(null)
    }
  }, [dirty])
}
