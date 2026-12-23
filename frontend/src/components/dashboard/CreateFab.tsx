"use client"

import { useContext, useEffect, useId, useRef, useState } from "react"
import { usePathname, useRouter, useSearchParams } from "next/navigation"
import { Bot, CalendarPlus, NotebookTabs, Plus, Video, X } from "lucide-react"
import { BotRequestDockContext } from "@/components/bot/BotRequestDockContext"
import { useGuestGate } from "@/lib/auth/guest-gate"
import { createLoginPath } from "@/lib/auth/redirects"
import { isMascotEnabled } from "@/lib/launch-flags"
import { useIsDesktop } from "@/lib/use-is-desktop"
import { useQuickMemo } from "@/components/memos/QuickMemoProvider"
import {
  CREATE_FAB_ACTIONS,
  calendarFabActions,
  createFabMascotPose,
  createFabMascotSrc,
  shouldShowCreateFab,
  shouldShowBotRequestMascot,
  projectIdForMascot,
  type CreateFabActionId,
} from "@/lib/create-fab"

const ACTION_ICONS = {
  memo: NotebookTabs,
  event: CalendarPlus,
  meet: Video,
} as const

export function CreateFab({ allowCreateActions = true, calendarDay }: { allowCreateActions?: boolean; calendarDay?: string }) {
  const { isGuest } = useGuestGate()
  const dock = useContext(BotRequestDockContext)
  const pathname = usePathname()
  const isDesktop = useIsDesktop()
  const searchParams = useSearchParams()
  const router = useRouter()
  const { openQuickMemo, projectScope } = useQuickMemo()
  const memoScope = projectScope?.projectId === projectIdForMascot(pathname) ? projectScope : null
  const mascotEnabled = isMascotEnabled()
  const [open, setOpen] = useState(false)
  const [blinking, setBlinking] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const menuId = useId()
  const triggerRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!open) return

    rootRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus()

    function onPointerDown(event: MouseEvent) {
      const target = event.target
      if (target instanceof Node && rootRef.current?.contains(target)) return
      closeMenu()
    }

    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") { closeMenu(); triggerRef.current?.focus() }
    }

    document.addEventListener("mousedown", onPointerDown)
    window.addEventListener("keydown", onKeyDown)
    return () => {
      document.removeEventListener("mousedown", onPointerDown)
      window.removeEventListener("keydown", onKeyDown)
    }
  }, [open])

  useEffect(() => {
    if (!mascotEnabled) return
    let timeoutId = 0
    const prefetch = () => {
      const blink = new window.Image()
      blink.src = createFabMascotSrc("blink")
    }
    const idle = window.requestIdleCallback
    if (typeof idle === "function") {
      const idleId = idle(prefetch, { timeout: 4000 })
      return () => window.cancelIdleCallback(idleId)
    }
    timeoutId = window.setTimeout(prefetch, 2500)
    return () => window.clearTimeout(timeoutId)
  }, [mascotEnabled])

  useEffect(() => {
    if (!mascotEnabled || open) return
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return

    let blinkOff = 0
    const blinkOn = window.setInterval(() => {
      setBlinking(true)
      blinkOff = window.setTimeout(() => setBlinking(false), 140)
    }, 5200)

    return () => {
      window.clearInterval(blinkOn)
      window.clearTimeout(blinkOff)
    }
  }, [mascotEnabled, open])

  function closeMenu() {
    setBlinking(false)
    setOpen(false)
  }

  function choose(id: CreateFabActionId, href: string | null) {
    closeMenu()
    if (id === "memo") {
      openQuickMemo(memoScope ?? undefined)
      return
    }
    if (href) router.push(isGuest ? createLoginPath(href) : href)
  }

  if (isGuest && !calendarDay) return null
  const showCreateActions = allowCreateActions && shouldShowCreateFab(pathname, searchParams.toString(), isDesktop)
  const showBot = !isGuest && Boolean(dock && shouldShowBotRequestMascot(pathname, searchParams.toString()))
  const actions = calendarDay ? calendarFabActions(calendarDay)
    : showCreateActions ? CREATE_FAB_ACTIONS
    : memoScope ? CREATE_FAB_ACTIONS.filter(action => action.id === "memo") : []
  if (!actions.length && !showBot) return null

  const menuLabel = mascotEnabled ? "マスコットメニュー" : open ? "操作メニューを閉じる" : "操作メニューを開く"
  const MenuIcon = open ? X : Plus

  return (
    <div className={`pointer-events-none fixed inset-x-0 bottom-0 z-50 flex px-4 justify-end md:right-6 pb-[calc(5.25rem+env(safe-area-inset-bottom))] md:inset-x-auto md:bottom-6 md:px-0 md:pb-0`}>
      <div className="pointer-events-auto relative" data-create-fab ref={rootRef} onKeyDown={event => {
        if (!open || !["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return
        event.preventDefault()
        const items = [...(rootRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? [])]
        const current = items.indexOf(document.activeElement as HTMLButtonElement)
        const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 : (current + (event.key === "ArrowUp" ? -1 : 1) + items.length) % items.length
        items[next]?.focus()
      }}>
        {open ? (
          <div
            className="absolute bottom-full right-0 mb-3 w-48 rounded-2xl border border-border-default bg-card p-1 shadow-sm"
            id={menuId}
            role="menu"
          >
            {calendarDay && <time role="presentation" dateTime={calendarDay} className="block px-3 py-2 text-xs text-text-secondary">{calendarDay.replaceAll("-", "/")}</time>}
            {showBot && <button className="flex min-h-11 w-full items-center gap-3 rounded-xl px-3 text-left text-sm font-medium text-text-primary outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-brand/40" role="menuitem" type="button" aria-haspopup="dialog" aria-controls={dock?.dialogId}
              onClick={() => { closeMenu(); triggerRef.current?.focus(); dock?.open() }}><Bot aria-hidden className="h-4 w-4 text-text-muted" />Botに頼む</button>}
            {actions.map((action) => {
              const Icon = ACTION_ICONS[action.id]
              return (
                <button
                  className="flex h-11 w-full items-center gap-3 rounded-xl px-3 text-left text-sm font-medium text-text-primary transition-colors hover:bg-hover"
                  key={action.id}
                  onClick={() => choose(action.id, action.href)}
                  role="menuitem"
                  type="button"
                >
                  <Icon aria-hidden className="h-4 w-4 text-text-muted" />
                  {action.id === "memo" && memoScope ? "メモを残す" : action.label}
                </button>
              )
            })}
            <span
              aria-hidden
              className="absolute -bottom-1.5 right-5 h-3 w-3 rotate-45 border-b border-r border-border-default bg-card"
            />
          </div>
        ) : null}
        <button
          aria-controls={open ? menuId : undefined}
          aria-expanded={open}
          aria-haspopup="menu"
          aria-label={showBot || memoScope || calendarDay ? menuLabel : "作成する"}
          ref={triggerRef}
          className={`flex h-14 w-14 items-center justify-center overflow-hidden shadow-sm transition-transform duration-200 ease-out hover:scale-105 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40 ${
            mascotEnabled ? "rounded-[22%]" : "rounded-full bg-brand text-brand-foreground"
          }`}
          onClick={() => {
            setBlinking(false)
            setOpen((current) => !current)
          }}
          type="button"
        >
          {mascotEnabled ? (
            // eslint-disable-next-line @next/next/no-img-element -- tiny static mascot pose
            <img
              alt=""
              aria-hidden
              className="h-14 w-14 object-cover"
              src={createFabMascotSrc(createFabMascotPose(open, blinking))}
            />
          ) : (
            <MenuIcon aria-hidden className="size-6" />
          )}
        </button>
      </div>
    </div>
  )
}
