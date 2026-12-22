"use client"

import Link from "next/link"
import { usePathname } from "next/navigation"
import { GlassHighlight, SelectionLens } from "@/components/glass/Glass"
import { mobileDestinations } from "@/components/layout/mobile-destinations"
import { MobileDrawer } from "@/components/layout/MobileDrawer"
import { ReNoteMark } from "@/components/layout/ReNoteMark"
import { useGuestGate } from "@/lib/auth/guest-gate"
import { guestRegisterReturnPath } from "@/lib/auth/redirects"

const PRIMARY_DESTINATIONS = mobileDestinations()

export function MobileHeader() {
  const pathname = usePathname()
  const { isGuest, openRegisterGate } = useGuestGate()

  return (
    <header data-mobile-chrome="header" className="z-40 grid h-14 w-full shrink-0 grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center border-b border-border-default bg-card/95 px-4 backdrop-blur-xl md:hidden">
      {!isGuest && <MobileDrawer />}
      <Link
        aria-label={isGuest ? undefined : "ReNote ホーム"}
        className={`group flex min-h-11 min-w-11 items-center rounded-xl outline-none focus-visible:ring-2 focus-visible:ring-brand/40 ${isGuest ? "gap-2.5 pr-3" : "justify-center"}`}
        href={isGuest ? "/" : "/dashboard"}
      >
        <span className="transition-transform group-active:scale-95">
          <ReNoteMark />
        </span>
        {isGuest && <span className="text-[15px] font-semibold tracking-[-0.01em] text-text-primary">ReNote</span>}
      </Link>

      <div aria-hidden />
      {isGuest && (
        <button
          className="inline-flex h-10 items-center justify-center justify-self-end rounded-lg bg-brand px-3 text-xs font-semibold text-white transition-colors hover:bg-brand-hover"
          onClick={() => openRegisterGate(guestRegisterReturnPath(pathname))}
          type="button"
        >
          無料登録
        </button>
      )}
    </header>
  )
}

export function MobileNavigation() {
  const pathname = usePathname()

  const active = PRIMARY_DESTINATIONS.find(item => item.isActive(pathname))

  return (
    <nav
      aria-label="主要ナビゲーション"
      data-mobile-chrome="nav"
      className="fixed inset-x-0 bottom-0 z-40 px-2 pb-[calc(0.5rem+env(safe-area-inset-bottom))] md:hidden"
    >
      <div data-glass-host="" className="glass-track relative isolate mx-auto grid h-16 max-w-md grid-cols-5 p-1">
        <SelectionLens mobileOnly value={active?.href ?? null} />
        {PRIMARY_DESTINATIONS.map((item) => {
          const Icon = item.icon
          const isActive = item === active
          return (
            <Link
              aria-current={isActive ? "page" : undefined}
              className={`group relative flex min-w-0 flex-col items-center justify-center gap-1 rounded-full outline-none focus-visible:ring-2 focus-visible:ring-brand ${
                isActive ? "text-brand-light" : "text-text-secondary hover:text-text-primary"
              }`}
              href={item.href}
              key={item.href}
            >
              {isActive && <GlassHighlight />}
              <Icon aria-hidden className="relative h-5 w-5 transition-transform group-active:scale-90" />
              <span className="relative w-full truncate text-center text-[10px] font-semibold leading-3">{item.label}</span>
            </Link>
          )
        })}
      </div>
    </nav>
  )
}
