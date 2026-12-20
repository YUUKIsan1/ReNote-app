import { useEffect } from "react"
import { setPopStateGuard } from "@/lib/navigation/history-guard"

export function useTaskEditGuard(dirty: boolean, submitting: boolean) {
  useEffect(() => {
    if (!dirty) return

    const canLeave = () => !submitting && window.confirm("編集を破棄しますか？\n保存していない変更は失われます。")
    function beforeUnload(event: BeforeUnloadEvent) {
      event.preventDefault()
      event.returnValue = true
    }

    function onClick(event: MouseEvent) {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
      if (!(event.target instanceof Element)) return
      const link = event.target.closest<HTMLAnchorElement>("a[href]")
      if (!link || link.hasAttribute("download") || link.hasAttribute("data-unsaved-guard-ignore")) return
      if (link.target && link.target !== "_self") return
      if (link.origin !== window.location.origin || link.pathname === window.location.pathname) return
      // TaskPopupProvider keeps the editor mounted and only changes the query.
      if (!link.target && link.dataset.taskPopup !== "false" && /^\/tasks\/[^/]+$/.test(link.pathname)) return
      if (!canLeave()) {
        event.preventDefault()
        event.stopPropagation()
      }
    }

    // popstate fires after the browser moves. Restore the editor without adding
    // an extra entry, and keep both traversals out of the Next.js router.
    const navigation = (window as Window & { navigation?: { currentEntry?: { index: number } | null } }).navigation
    const editPath = window.location.pathname
    let editIndex = navigation?.currentEntry?.index
    let restoring = false
    function onPopState(event: Event) {
      const index = navigation?.currentEntry?.index
      if (window.location.pathname === editPath) {
        if (restoring) event.stopImmediatePropagation()
        restoring = false
        editIndex = index
        return
      }
      if (canLeave()) return
      event.stopImmediatePropagation()
      restoring = true
      if (editIndex !== undefined && index !== undefined && editIndex !== index) {
        window.history.go(editIndex - index)
      } else {
        // Browsers without the Navigation API only expose one-step Back reliably.
        window.history.forward()
      }
    }

    window.addEventListener("beforeunload", beforeUnload)
    document.addEventListener("click", onClick, true)
    setPopStateGuard(onPopState)
    return () => {
      window.removeEventListener("beforeunload", beforeUnload)
      document.removeEventListener("click", onClick, true)
      setPopStateGuard(null)
    }
  }, [dirty, submitting])
}
