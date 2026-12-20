import { useEffect, useState } from "react"

// Offset of the visual viewport bottom from the layout viewport bottom.
// On iOS the software keyboard does not resize the layout viewport, so this
// is the reliable way to pin UI just above the keyboard.
export function useVisualViewportOffset() {
  const [offset, setOffset] = useState(0)

  useEffect(() => {
    const viewport = window.visualViewport
    if (!viewport) return
    const update = () => {
      setOffset(Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop))
    }
    update()
    viewport.addEventListener("resize", update)
    viewport.addEventListener("scroll", update)
    return () => {
      viewport.removeEventListener("resize", update)
      viewport.removeEventListener("scroll", update)
    }
  }, [])

  return offset
}
