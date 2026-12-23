"use client"

import { ActionLabel } from "@/components/common/ActionFeedback"
import { RefObject, useCallback, useEffect, useRef, useState } from "react"
import { Check, CheckSquare, Heading, List } from "lucide-react"
import {
  applyMarkdownEditorAction,
  type MarkdownEditorActionId,
} from "@/lib/markdown-editor-actions"
import { useVisualViewportOffset } from "@/lib/visual-viewport"
import { useMobileKeyboardOpen } from "@/lib/navigation/mobile-keyboard"
import { createSupabaseBrowserClient } from "@/lib/supabase/client"
import { readFreshBrowserSessionUserId } from "@/lib/api/client"
import { createHistoryGuardEntry, setPopStateGuard } from "@/lib/navigation/history-guard"
import { migrateOwnedDraft, readOwnedDraftRecord, writeOwnedDraft, type OwnedDraft } from "@/lib/documents/unsaved-draft"

const ACTIONS: Array<{ id: MarkdownEditorActionId; label: string; icon: typeof Heading }> = [
  { id: "heading", label: "見出し", icon: Heading },
  { id: "unordered-list", label: "箇条書き", icon: List },
  { id: "checklist", label: "チェック", icon: CheckSquare },
]

// Restores only a draft saved by the currently signed-in account.
export async function readUnsavedDraftRecord<T>(key: string, expectedOwner?: string): Promise<OwnedDraft<T> | null> {
  try {
    const ownerId = await readFreshBrowserSessionUserId()
    if (expectedOwner && ownerId !== expectedOwner) return null
    migrateOwnedDraft(sessionStorage, localStorage, key, ownerId)
    return readOwnedDraftRecord<T>(localStorage, key, ownerId)
  } catch {
    return null
  }
}

export async function readUnsavedDraft<T>(key: string): Promise<T | null> {
  return (await readUnsavedDraftRecord<T>(key))?.value ?? null
}
export function clearUnsavedDraft(key: string) {
  for (const name of ["localStorage", "sessionStorage"] as const) {
    try { window[name].removeItem(key) } catch { /* Storage can be disabled. */ }
  }
}

export function useUnsavedChangesGuard(dirty: boolean, draftKey?: string, draftValue?: unknown, expectedOwner?: string, guardNavigation = true) {
  // Set once the component unmounts: the guard's cleanup must not rewind
  // history for a navigation the user already confirmed.
  const unmountedRef = useRef(false)
  useEffect(() => {
    unmountedRef.current = false
    return () => { unmountedRef.current = true }
  }, [])

  // Set by markSaved() after a successful save: stops draft persistence and the
  // leave guard so re-renders during the post-save navigation cannot write the
  // cleared draft back or prompt for a save that already succeeded.
  const savedRef = useRef(false)
  const markSaved = useCallback(() => {
    savedRef.current = true
  }, [])

  const [draftSaveError, setDraftSaveError] = useState(false)
  const [ownerId, setOwnerId] = useState<string | null>(null)
  const activeOwner = useRef<string | null>(null)
  useEffect(() => {
    let active = true, changed = false
    const accept = (id: string | null) => {
      if (!active) return
      // Never rebind an editor's private input to a different account.
      if (!id || (expectedOwner && id !== expectedOwner) || (activeOwner.current && activeOwner.current !== id)) {
        activeOwner.current = null
        savedRef.current = true
        setOwnerId(null)
        return
      }
      activeOwner.current = id
      setOwnerId(id)
    }
    const { data } = createSupabaseBrowserClient().auth.onAuthStateChange((_event, session) => {
      changed = true
      accept(session?.user.id ?? null)
    })
    void readFreshBrowserSessionUserId().then(id => { if (!changed) accept(id) }).catch(() => { if (!changed) accept(null) })
    return () => { active = false; activeOwner.current = null; data.subscription.unsubscribe() }
  }, [expectedOwner])

  useEffect(() => {
    if (!dirty || !draftKey || savedRef.current || !ownerId) return
    const persist = () => {
      if (savedRef.current || unmountedRef.current || activeOwner.current !== ownerId) return
      try {
        writeOwnedDraft(localStorage, draftKey, ownerId, draftValue ?? {})
        setDraftSaveError(false)
      } catch { setDraftSaveError(true) }
    }
    persist()
    window.addEventListener("pagehide", persist)
    document.addEventListener("visibilitychange", persist)
    return () => {
      window.removeEventListener("pagehide", persist)
      document.removeEventListener("visibilitychange", persist)
    }
  }, [dirty, draftKey, draftValue, ownerId])

  useEffect(() => {
    if (!dirty || !guardNavigation) return

    const CONFIRM_MESSAGE = "保存していない変更があります。このまま移動しますか？"
    const editPath = location.pathname
    let confirmedLeave = false
    // True while walking forward back to the guard entry after the user
    // cancelled a multi-step history jump. Intermediate entries must not
    // trigger another confirm.
    let restoring = false

    // A copied entry on top of the real one: one Back press can only land on
    // this page's own entry (same URL, same router state), so the confirm
    // always runs before the previous page is reached.
    const guardEntry = createHistoryGuardEntry(history.state)
    history.pushState(guardEntry.state, "")

    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (savedRef.current) return
      event.preventDefault()
    }
    const onClick = (event: MouseEvent) => {
      if (savedRef.current) return
      const anchor = (event.target as HTMLElement).closest("a[href]")
      if (!anchor) return
      const href = anchor.getAttribute("href") ?? ""
      if (!href || href.startsWith("#") || anchor.getAttribute("target") === "_blank") return
      if (anchor.getAttribute("data-unsaved-guard-ignore") !== null) return
      if (!window.confirm(CONFIRM_MESSAGE)) {
        event.preventDefault()
        event.stopPropagation()
      }
    }
    // Runs through the app-wide popstate gate, which is registered before the
    // Next.js router's listener. When the leave is cancelled the event is
    // stopped there, so the router never renders the previous page (which
    // would unmount this editor and drop the unsaved input on a multi-step jump).
    const onPopState = (event: Event) => {
      if (confirmedLeave || savedRef.current) return
      if (guardEntry.isCurrentEntry(history.state)) {
        restoring = false
        event.stopImmediatePropagation()
        return
      }
      if (restoring) {
        // Still walking forward toward the guard entry (top of stack).
        event.stopImmediatePropagation()
        history.forward()
        return
      }
      if (window.confirm(CONFIRM_MESSAGE)) {
        confirmedLeave = true
        // A one-step Back lands on this page's own entry (same URL): one more
        // Back actually leaves. A multi-step jump has already left the page.
        if (location.pathname === editPath) history.back()
        return
      }
      event.stopImmediatePropagation()
      restoring = true
      history.forward()
    }

    window.addEventListener("beforeunload", onBeforeUnload)
    document.addEventListener("click", onClick, true)
    setPopStateGuard(onPopState)
    return () => {
      window.removeEventListener("beforeunload", onBeforeUnload)
      document.removeEventListener("click", onClick, true)
      setPopStateGuard(null)
      // The guard copy is still on top (e.g. save cleared dirty): drop it so a
      // later Back does not stop on a duplicate of this page.
      if (!confirmedLeave && !savedRef.current && !unmountedRef.current) history.back()
    }
  }, [dirty, draftKey, guardNavigation])

  return { markSaved, draftSaveError }
}

export function DocumentEditToolbar({
  disabled,
  formattingDisabled = false,
  inDialog = false,
  saveDisabled = false,
  submitLabel = "保存",
  submitting,
  textareaRef,
  value,
  onChange,
}: {
  disabled?: boolean
  /** プレビュー表示中など、textarea が見えていないときは書式ボタンだけ無効にする（保存は可能）。 */
  formattingDisabled?: boolean
  /** モーダル内では Bottom Nav がないので、モーダルの下端に固定する。 */
  inDialog?: boolean
  /** オフラインなど、保存だけを押せなくする。 */
  saveDisabled?: boolean
  submitLabel?: "保存" | "作成する"
  submitting: boolean
  textareaRef: RefObject<HTMLTextAreaElement | null>
  value: string
  onChange: (value: string) => void
}) {
  const keyboardOffset = useVisualViewportOffset()
  const keyboardOpen = useMobileKeyboardOpen()

  function apply(action: MarkdownEditorActionId) {
    if (disabled || submitting || formattingDisabled) return
    const textarea = textareaRef.current
    if (!textarea) return
    const result = applyMarkdownEditorAction(
      value,
      { start: textarea.selectionStart, end: textarea.selectionEnd },
      action,
    )
    onChange(result.value)
    requestAnimationFrame(() => {
      textarea.focus()
      textarea.setSelectionRange(result.start, result.end)
    })
  }

  return (
    <div
      className={`z-40 border-t border-border-default px-3 pt-2 backdrop-blur md:hidden ${inDialog
        ? "sticky -mx-4 -mb-4 bg-card/95 pb-2 sm:-mx-7 sm:-mb-6"
        : "fixed inset-x-0 bg-primary/95 pb-[calc(0.5rem+env(safe-area-inset-bottom))]"}`}
      style={{
        bottom:
          keyboardOpen || keyboardOffset > 0
            ? keyboardOffset
            : inDialog ? 0 : "calc(4.5rem + env(safe-area-inset-bottom))",
      }}
    >
      <div className="mx-auto flex max-w-3xl items-center gap-1">
        {ACTIONS.map((action) => {
          const Icon = action.icon
          return (
            <button
              aria-label={action.label}
              className="grid h-11 w-11 shrink-0 place-items-center rounded-md text-text-muted transition-colors hover:bg-hover hover:text-text-primary disabled:cursor-not-allowed disabled:opacity-40"
              disabled={disabled || submitting || formattingDisabled}
              key={action.id}
              onClick={() => apply(action.id)}
              title={action.label}
              type="button"
            >
              <Icon aria-hidden className="h-4 w-4" />
            </button>
          )
        })}
        <button
          aria-busy={submitting}
          className="action-primary ml-auto"
          aria-label={saveDisabled ? `${submitLabel}（オフラインのため使えません）` : undefined}
          disabled={disabled || submitting || saveDisabled}
          type="submit"
        >
          <ActionLabel busy={submitting} pendingText={submitLabel === "作成する" ? "作成中…" : "保存中…"} icon={<Check className="h-4 w-4" />}>{submitLabel}</ActionLabel>
        </button>
      </div>
    </div>
  )
}
