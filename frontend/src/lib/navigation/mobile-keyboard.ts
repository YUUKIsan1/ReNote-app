import { useEffect, useState } from "react"

// Larger than collapsing browser bars, smaller than any software keyboard.
const KEYBOARD_MIN_HEIGHT = 150

type KeyboardState = { open: boolean; width: number; fullHeight: number }

export function initialKeyboardState(width: number, height: number): KeyboardState {
  return { open: false, width, fullHeight: height }
}

export function nextKeyboardState(
  state: KeyboardState,
  { width, height, editing }: { width: number; height: number; editing: boolean },
): KeyboardState {
  if (width !== state.width) return initialKeyboardState(width, height)
  if (!state.open && !editing) return initialKeyboardState(width, height)
  const fullHeight = Math.max(state.fullHeight, height)
  // Blur comes before the keyboard closes; only the viewport tells when it is gone.
  return { width, fullHeight, open: fullHeight - height > KEYBOARD_MIN_HEIGHT }
}

function isEditing() {
  const element = document.activeElement
  return element instanceof HTMLElement && (element.isContentEditable || element.matches("input, textarea"))
}

/**
 * True while the software keyboard is open. Both behaviours are covered:
 * Android shrinks the layout viewport, iOS only the visual one.
 */
export function useMobileKeyboardOpen() {
  const [open, setOpen] = useState(false)

  useEffect(() => {
    const viewport = window.visualViewport
    if (!viewport) return
    // Multiplying by scale keeps pinch zoom from looking like a keyboard.
    const size = () => ({ width: Math.round(viewport.width * viewport.scale), height: viewport.height * viewport.scale })
    const start = size()
    let state = initialKeyboardState(start.width, start.height)
    const update = () => {
      state = nextKeyboardState(state, { ...size(), editing: isEditing() })
      setOpen(state.open)
    }
    viewport.addEventListener("resize", update)
    return () => viewport.removeEventListener("resize", update)
  }, [])

  return open
}
