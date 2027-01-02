"use client"

import { useEffect, useId, useRef } from "react"
import type { ReactNode } from "react"
import { MoreHorizontal } from "lucide-react"

export function DocumentActionsMenu({ children }: { children: ReactNode }) {
  const detailsRef = useRef<HTMLDetailsElement>(null)
  const contentId = useId()

  useEffect(() => {
    function closeIfOutside(event: PointerEvent | FocusEvent) {
      const details = detailsRef.current
      if (details?.open && event.target instanceof Node && !details.contains(event.target)) {
        details.open = false
      }
    }

    function onKeyDown(event: KeyboardEvent) {
      const details = detailsRef.current
      if (event.key !== "Escape" || !details?.open) return
      event.preventDefault()
      details.open = false
      details.querySelector("summary")?.focus()
    }

    window.document.addEventListener("pointerdown", closeIfOutside)
    // WebKit can blur the summary without focusing the tapped button before click.
    window.document.addEventListener("focusin", closeIfOutside)
    // Capture: an open menu closes before the dialog around it sees Escape.
    window.addEventListener("keydown", onKeyDown, true)
    return () => {
      window.document.removeEventListener("pointerdown", closeIfOutside)
      window.document.removeEventListener("focusin", closeIfOutside)
      window.removeEventListener("keydown", onKeyDown, true)
    }
  }, [])

  return (
    <details
      className="relative shrink-0"
      onClick={(event) => {
        if (!(event.target instanceof Element) || !event.target.closest("button, a")) return
        event.currentTarget.open = false
        event.currentTarget.querySelector("summary")?.focus()
      }}
      ref={detailsRef}
    >
      <summary
        aria-controls={contentId}
        aria-label="その他の操作"
        className="flex h-11 w-11 cursor-pointer list-none items-center justify-center rounded-md border border-border-default text-text-secondary transition-colors hover:bg-hover hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40 [&::-webkit-details-marker]:hidden"
        title="その他の操作"
      >
        <MoreHorizontal aria-hidden className="h-5 w-5" />
      </summary>
      <div
        aria-label="ドキュメントのその他の操作"
        className="absolute right-0 top-full z-30 mt-2 max-h-[calc(100dvh-12rem)] w-72 max-w-[calc(100vw-2rem)] overflow-y-auto rounded-lg border border-border-default bg-card p-1.5 shadow-lg"
        id={contentId}
        role="group"
      >
        {children}
      </div>
    </details>
  )
}
