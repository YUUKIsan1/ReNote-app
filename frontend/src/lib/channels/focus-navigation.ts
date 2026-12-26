import { createContext, useContext, useLayoutEffect } from "react"
import { setPopStateGuard } from "@/lib/navigation/history-guard"

export const FocusNavigationContext = createContext<((active: boolean) => void) | null>(null)

export function useFocusNavigation(active: boolean) {
  const setActive = useContext(FocusNavigationContext)

  useLayoutEffect(() => {
    if (!active) return
    setActive?.(true)
    const scrollArea = document.querySelector<HTMLElement>("[data-app-scroll]")
    if (scrollArea) scrollArea.scrollTop = 0
    const path = window.location.pathname
    const navigation = (window as Window & { navigation?: { currentEntry?: { index: number } | null } }).navigation
    const startIndex = navigation?.currentEntry?.index

    // A same-document Back/Forward has already changed the URL when popstate fires.
    // Keep both traversals out of Next so the timer and unsent note stay mounted.
    setPopStateGuard(event => {
      event.stopImmediatePropagation()
      if (window.location.pathname === path) return
      const currentIndex = navigation?.currentEntry?.index
      if (startIndex !== undefined && currentIndex !== undefined && startIndex !== currentIndex) {
        window.history.go(startIndex - currentIndex)
      } else {
        window.history.forward()
      }
    })
    function blockLink(event: MouseEvent) {
      if (!(event.target instanceof Element)) return
      const link = event.target.closest<HTMLAnchorElement>("a[href]")
      if (!link || link.origin !== window.location.origin || link.target === "_blank") return
      event.preventDefault()
      event.stopPropagation()
    }
    document.addEventListener("click", blockLink, true)
    return () => {
      document.removeEventListener("click", blockLink, true)
      setPopStateGuard(null)
      setActive?.(false)
    }
  }, [active, setActive])
}
