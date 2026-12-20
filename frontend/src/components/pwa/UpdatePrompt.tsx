"use client"

import { useSerwist } from "@serwist/turbopack/react"
import { usePathname } from "next/navigation"
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react"
import { UpdatePromptController, type UpdateAction } from "@/lib/pwa/update-controller"
import { canShowUpdatePrompt, shouldPresentUpdatePrompt, type UpdatePromptAuthState } from "@/lib/pwa/update-prompt-gate"
import { createSupabaseBrowserClient } from "@/lib/supabase/client"

const UPDATE_CHECK_INTERVAL_MS = 30 * 60 * 1000

// True while a visible modal owns the focus scope — confirm dialogs
// (role="alertdialog") and ordinary modals alike. HeroUI Modal.Dialog sets
// role="dialog" with data-slot="modal-dialog" but no aria-modal attribute.
// Showing the prompt over one would leave it actionable via keyboard while
// hidden behind the overlay, so the prompt defers until it closes.
function hasBlockingModal() {
  if (typeof document === "undefined") return false
  return Array.from(
    document.querySelectorAll<HTMLElement>(
      'dialog[open], [role="alertdialog"], [role="dialog"][aria-modal="true"], [role="dialog"][data-slot="modal-dialog"]',
    ),
  ).some((element) => element.getClientRects().length > 0 && element.closest("[data-update-prompt]") == null)
}

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(",")

// ログイン状態。確認が終わるまでは "loading"（その間は出さない）。
function useUpdatePromptAuth(): UpdatePromptAuthState {
  const [auth, setAuth] = useState<UpdatePromptAuthState>("loading")
  useEffect(() => {
    let active = true
    const supabase = createSupabaseBrowserClient()
    const apply = (signedIn: boolean) => {
      if (active) setAuth(signedIn ? "signed_in" : "signed_out")
    }
    supabase.auth.getSession().then(({ data }) => apply(Boolean(data.session))).catch(() => apply(false))
    const { data: listener } = supabase.auth.onAuthStateChange((_event, session) => apply(Boolean(session)))
    return () => {
      active = false
      listener.subscription.unsubscribe()
    }
  }, [])
  return auth
}

export function UpdatePrompt() {
  const { serwist } = useSerwist()
  const pathname = usePathname()
  const auth = useUpdatePromptAuth()
  // LP・ログアウト時・公開 Post・認証画面などでは出さない。更新待ちの状態は保持し、
  // ログイン後のアプリ画面に入った時点で表示する。
  const allowed = canShowUpdatePrompt(pathname, auth)
  const [controller] = useState(() => new UpdatePromptController())
  // 表示要求だけを持つ。画面に出せるかは allowed と他モーダルを見て毎回決める。
  const [requested, setRequested] = useState(false)
  // commit 後の判定結果。render 中の DOM は同じ更新で開閉するダイアログをまだ反映しない。
  const [presented, setPresented] = useState(false)
  const lastCheckRef = useRef(0)
  const dialogRef = useRef<HTMLElement>(null)
  const dismissButtonRef = useRef<HTMLButtonElement>(null)
  const previousFocusRef = useRef<HTMLElement | null>(null)

  const applyActions = useCallback((actions: UpdateAction[]) => {
    for (const action of actions) {
      if (action === "show") setRequested(true)
      else if (action === "hide") setRequested(false)
      else if (action === "skip-waiting") serwist?.messageSkipWaiting()
      else if (action === "reload") window.location.reload()
    }
  }, [serwist])

  const dismiss = useCallback(() => {
    applyActions(controller.dismiss())
  }, [applyActions, controller])

  useEffect(() => {
    if (!serwist) return

    const onWaiting = () => {
      void navigator.serviceWorker.getRegistration("/").then((registration) => {
        applyActions(controller.onWaiting(registration?.waiting ?? null))
      })
    }
    const onControlling = () => {
      applyActions(controller.onControlling(navigator.serviceWorker.controller))
    }
    serwist.addEventListener("waiting", onWaiting)
    serwist.addEventListener("controlling", onControlling)

    // Insurance: a waiting SW installed before this page loaded.
    void navigator.serviceWorker?.getRegistration("/").then((registration) => {
      if (registration?.waiting && navigator.serviceWorker.controller) {
        applyActions(controller.onWaiting(registration.waiting))
      }
    })

    // iOS PWAs resume from the background without a reload, so check for a
    // new SW when the app comes back to the foreground (throttled).
    const onVisible = () => {
      if (document.visibilityState !== "visible") return
      if (Date.now() - lastCheckRef.current < UPDATE_CHECK_INTERVAL_MS) return
      lastCheckRef.current = Date.now()
      void serwist.update()
    }
    document.addEventListener("visibilitychange", onVisible)

    return () => {
      serwist.removeEventListener("waiting", onWaiting)
      serwist.removeEventListener("controlling", onControlling)
      document.removeEventListener("visibilitychange", onVisible)
    }
  }, [serwist, controller, applyActions])

  // 公開画面や却下では表示を下ろす。要求そのものは残す。
  if ((!requested || !allowed) && presented) setPresented(false)
  // 判定は commit 後（描画前）に行う。observer を先に張り、直後にも一度見る。
  // 遅れて差し込まれるダイアログを取りこぼさず、既に閉じたダイアログで出しっぱなしにしない。
  useLayoutEffect(() => {
    if (!requested || !allowed) return
    const sync = () => {
      const next = !hasBlockingModal()
      setPresented((current) => (current === next ? current : next))
    }
    const observer = new MutationObserver(sync)
    observer.observe(document.body, { childList: true, subtree: true, attributes: true })
    sync()
    return () => observer.disconnect()
  }, [requested, allowed])
  const visible = shouldPresentUpdatePrompt({ requested, allowed, blockingModal: !presented })

  // Same focus lifecycle as TaskDetailDialog: grab focus on open, trap Tab
  // inside, Escape dismisses, restore focus and unlock scroll on close.
  // role="alertdialog" on the panel tells lower dialogs to ignore our keys.
  useEffect(() => {
    if (!visible) return

    previousFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = "hidden"
    dismissButtonRef.current?.focus()

    function handleKeyDown(event: KeyboardEvent) {
      if (event.defaultPrevented) return

      if (event.key === "Escape") {
        event.preventDefault()
        dismiss()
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
      previousFocusRef.current?.focus()
    }
  }, [visible, dismiss])

  if (!visible) return null

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center p-4" data-update-prompt="" role="presentation">
      <div aria-hidden className="absolute inset-0 bg-black/45 backdrop-blur-[1px]" />
      <section
        aria-label="新しいバージョンがあります"
        aria-modal="true"
        className="relative w-full max-w-sm rounded-xl border border-border-default bg-primary p-5 shadow-xl"
        ref={dialogRef}
        role="alertdialog"
      >
        <p className="text-sm font-semibold text-text-primary">新しいバージョンがあります</p>
        <p className="mt-2 text-xs text-text-muted">更新すると最新版に切り替わります。入力中の内容は失われる場合があります。</p>
        <div className="mt-4 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={dismiss}
            ref={dismissButtonRef}
            className="inline-flex h-9 items-center justify-center rounded-lg px-3 text-sm font-medium text-text-secondary transition-colors hover:bg-hover hover:text-text-primary"
          >
            あとで
          </button>
          <button
            type="button"
            onClick={() => applyActions(controller.accept())}
            className="inline-flex h-9 items-center justify-center rounded-lg bg-brand px-3 text-sm font-medium text-brand-foreground transition-colors hover:bg-brand-hover"
          >
            更新
          </button>
        </div>
      </section>
    </div>
  )
}
