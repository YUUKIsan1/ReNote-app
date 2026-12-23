"use client"

import { FileText, ListTodo, X } from "lucide-react"
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react"

type CloseGuard = () => boolean | Promise<boolean>
const TaskDialogContext = createContext<{
  register: (guard: CloseGuard) => () => void
  setSaving: (saving: boolean) => void
  requestClose: () => Promise<boolean>
  confirmLeave: () => Promise<boolean>
} | null>(null)

/** Runs the editor's close guard without closing, for moves that stay inside the dialog. */
export function useTaskDetailConfirmLeave() {
  return useContext(TaskDialogContext)?.confirmLeave
}

export function useTaskDetailCloseGuard(guard: CloseGuard, saving: boolean) {
  const dialog = useContext(TaskDialogContext)
  useEffect(() => dialog?.register(guard), [dialog, guard])
  useEffect(() => {
    dialog?.setSaving(saving)
    return () => dialog?.setSaving(false)
  }, [dialog, saving])
  return dialog?.requestClose
}

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(",")

function hasOpenAlertDialog() {
  return document.querySelector('[role="alertdialog"]') !== null
}

export function TaskDetailDialog({
  children,
  onClose,
  presentation = "drawer",
  appearance = "standard",
  returnFocusSelector,
  size = "default",
  title = "タスク詳細",
  layer = "default",
  id,
  headerAction,
}: {
  children: ReactNode
  onClose: () => void
  presentation?: "drawer" | "modal"
  appearance?: "standard" | "task" | "document"
  returnFocusSelector?: string
  size?: "default" | "wide" | "compact"
  title?: string
  layer?: "default" | "bot"
  id?: string
  headerAction?: ReactNode
}) {
  const glassModal = presentation === "modal" && appearance !== "standard"
  const TitleIcon = appearance === "document" ? FileText : ListTodo
  const onCloseRef = useRef(onClose)
  useEffect(() => { onCloseRef.current = onClose }, [onClose])
  const closeButtonRef = useRef<HTMLButtonElement>(null)
  const dialogRef = useRef<HTMLElement>(null)
  const previousFocusRef = useRef<HTMLElement | null>(null)
  const closeGuard = useRef<CloseGuard | null>(null)
  const closePending = useRef(false)
  const [saving, setSaving] = useState(false)
  const register = useCallback((guard: CloseGuard) => {
    closeGuard.current = guard
    return () => { if (closeGuard.current === guard) closeGuard.current = null }
  }, [])
  const requestClose = useCallback(async () => {
    if (closePending.current) return false
    closePending.current = true
    try {
      if (closeGuard.current && !await closeGuard.current()) return false
      onCloseRef.current()
      return true
    } finally { closePending.current = false }
  }, [])
  const confirmLeave = useCallback(async () => {
    if (closePending.current) return false
    closePending.current = true
    try {
      return closeGuard.current ? await closeGuard.current() : true
    } finally { closePending.current = false }
  }, [])
  const context = useMemo(() => ({ register, setSaving, requestClose, confirmLeave }), [register, requestClose, confirmLeave])

  useEffect(() => {
    previousFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = "hidden"
    closeButtonRef.current?.focus()

    function handleKeyDown(event: KeyboardEvent) {
      if (event.defaultPrevented) return
      const dialogs = document.querySelectorAll('[role="dialog"][aria-modal="true"]')
      if (dialogs.length && dialogs[dialogs.length - 1] !== dialogRef.current) return

      if (event.key === "Escape") {
        // ConfirmDialog is rendered in a portal, so it is outside this panel's focus scope.
        // Keep the Task panel open while the confirmation is the active decision surface.
        if (hasOpenAlertDialog()) return
        event.preventDefault()
        void requestClose()
        return
      }

      if (event.key !== "Tab") return

      const focusable = Array.from(
        dialogRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR) ?? [],
      ).filter((element) => !element.hasAttribute("disabled") && element.getClientRects().length > 0)
      if (focusable.length === 0) return

      const first = focusable[0]
      const last = focusable[focusable.length - 1]

      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }

    document.addEventListener("keydown", handleKeyDown)
    return () => {
      document.removeEventListener("keydown", handleKeyDown)
      document.body.style.overflow = previousOverflow
      const target = returnFocusSelector
        ? document.querySelector<HTMLElement>(returnFocusSelector)
        : previousFocusRef.current
      target?.focus()
    }
  }, [requestClose, returnFocusSelector])

  const modalWidth = size === "wide" ? "max-w-6xl" : size === "compact" ? "max-w-2xl" : "max-w-4xl"
  // Keep the panel opaque even when the optional glass styles are missing.
  const panelClass = glassModal
    ? "glass-enter isolate max-h-full max-w-5xl rounded-3xl bg-card"
    : presentation === "modal"
      ? `max-h-full rounded-xl border border-border-default bg-primary shadow-xl ${modalWidth}`
      : "h-full max-w-5xl border-l border-border-default bg-primary shadow-2xl"

  return (
    <div
      className={`fixed inset-0 ${layer === "bot" ? "z-[90]" : "z-[70]"} flex ${
        glassModal
          ? "items-center justify-center px-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] pt-[max(0.5rem,env(safe-area-inset-top))] sm:px-6 sm:py-6"
          : presentation === "modal" ? "items-center justify-center p-4 sm:p-6" : "justify-end"
      }`}
      role="presentation"
    >
      <button
        aria-hidden
        className={`absolute inset-0 cursor-default bg-black/45 ${glassModal ? "glass-scrim" : "backdrop-blur-[1px]"}`}
        disabled={saving}
        onClick={() => void requestClose()}
        tabIndex={-1}
        type="button"
      />
      <section
        ref={dialogRef}
        id={id}
        aria-label={title}
        aria-modal="true"
        className={`relative flex w-full min-w-0 flex-col ${panelClass}`}
        role="dialog"
      >
        {glassModal && <div aria-hidden className="glass-surface pointer-events-none absolute inset-0 -z-10" />}
        <header className={`relative flex h-14 shrink-0 items-center border-b border-border-default px-4 sm:px-6 ${layer === "bot" ? "justify-center" : "justify-between"}`}>
          <p className={`flex min-w-0 items-center gap-2 text-sm font-semibold text-text-primary ${layer === "bot" ? "px-11 text-center" : "pr-4"}`}>
            {glassModal && <TitleIcon aria-hidden className="h-5 w-5 shrink-0 text-brand" />}
            <span className="truncate">{title}</span>
          </p>
          <button
            ref={closeButtonRef}
            aria-label="閉じる"
            className={`action-icon shrink-0 ${layer === "bot" ? "absolute left-2 sm:left-4" : ""}`}
            disabled={saving}
            onClick={() => void requestClose()}
            type="button"
          >
            <X aria-hidden className="h-5 w-5" />
          </button>
          {headerAction && <div className="absolute right-2 sm:right-4">{headerAction}</div>}
        </header>
        <div
          className={`min-h-0 flex-1 overflow-y-auto overscroll-contain ${
            glassModal ? "rounded-b-3xl" : presentation === "modal" ? "p-4 sm:p-6" : ""
          }`}
        >
          <TaskDialogContext.Provider value={context}>{children}</TaskDialogContext.Provider>
        </div>
      </section>
    </div>
  )
}
