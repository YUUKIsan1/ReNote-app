"use client"

import { Button } from "@heroui/react/button"
import { Drawer } from "@heroui/react/drawer"
import { Inbox, LogOut, Newspaper, Settings, UserRound } from "lucide-react"
import Link from "next/link"
import { usePathname } from "next/navigation"
import { useState } from "react"
import { GlassHighlight, SelectionLens } from "@/components/glass/Glass"
import { mobileDestinations } from "@/components/layout/mobile-destinations"
import { GlobalSearch } from "@/components/layout/GlobalSearch"
import { ReNoteMark } from "@/components/layout/ReNoteMark"
import { HeaderProfileAvatar } from "@/components/layout/HeaderProfileAvatar"
import { useNotifications } from "@/hooks/useNotifications"
import { useGuestGate } from "@/lib/auth/guest-gate"
import { guestRegisterReturnPath } from "@/lib/auth/redirects"
import { signOutAndRedirect } from "@/lib/auth/sign-out-client"

const PRIMARY_DESTINATIONS = mobileDestinations()
const ACCOUNT_LINKS = [
  { href: "/me", icon: UserRound, label: "マイページ" },
  { href: "/posts", icon: Newspaper, label: "投稿タイムライン" },
  { href: "/settings", icon: Settings, label: "設定" },
] as const

export function MobileHeader() {
  const pathname = usePathname()
  const { unreadCount } = useNotifications()
  const { isGuest, openRegisterGate } = useGuestGate()
  const homeHref = isGuest ? "/" : "/dashboard"

  return (
    <header data-mobile-chrome="header" className="z-40 grid h-14 w-full shrink-0 grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center border-b border-border-default bg-card/95 px-4 backdrop-blur-xl md:hidden">
      <Link
        className="group flex min-h-11 items-center gap-2.5 rounded-xl pr-3 outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
        href={homeHref}
      >
        <span className="transition-transform group-active:scale-95">
          <ReNoteMark />
        </span>
        <span className="text-[15px] font-semibold tracking-[-0.01em] text-text-primary">ReNote</span>
      </Link>

      <div aria-hidden />
      {isGuest ? (
        <button
          className="inline-flex h-10 items-center justify-center justify-self-end rounded-lg bg-brand px-3 text-xs font-semibold text-white transition-colors hover:bg-brand-hover"
          onClick={() => openRegisterGate(guestRegisterReturnPath(pathname))}
          type="button"
        >
          無料登録
        </button>
      ) : (
        <div className="flex items-center justify-self-end gap-1">
          <GlobalSearch compact />
          <Link
            aria-label={unreadCount > 0 ? `通知、未読 ${unreadCount} 件` : "通知"}
            className="relative grid h-11 w-11 place-items-center rounded-full text-text-secondary outline-none transition-colors hover:bg-hover hover:text-text-primary focus-visible:ring-2 focus-visible:ring-brand/40 active:bg-secondary"
            href="/inbox"
          >
            <Inbox aria-hidden className="h-5 w-5" />
            {unreadCount > 0 && (
              <span
                aria-hidden
                className="absolute right-2.5 top-2.5 h-2 w-2 rounded-full bg-brand ring-2 ring-card"
              />
            )}
          </Link>
          <MobileAccountMenu />
        </div>
      )}
    </header>
  )
}

function MobileAccountMenu() {
  const [isDrawerOpen, setIsDrawerOpen] = useState(false)
  const [isConfirmingSignOut, setIsConfirmingSignOut] = useState(false)
  const [isSigningOut, setIsSigningOut] = useState(false)
  const [signOutError, setSignOutError] = useState<string | null>(null)
  async function handleSignOut() {
    setIsSigningOut(true)
    setSignOutError(null)
    try {
      await signOutAndRedirect()
    } catch {
      setSignOutError("ログアウトできませんでした。通信状態を確認して、もう一度お試しください。")
    } finally {
      setIsSigningOut(false)
    }
  }

  return (
    <Drawer
      isOpen={isDrawerOpen}
      onOpenChange={(isOpen) => {
        setIsDrawerOpen(isOpen)
        if (!isOpen) {
          setIsConfirmingSignOut(false)
          setSignOutError(null)
        }
      }}
    >
      <Drawer.Trigger
        aria-label="アカウントメニュー"
        className="grid h-11 w-11 place-items-center rounded-full text-text-secondary outline-none transition-colors hover:bg-hover hover:text-text-primary focus-visible:ring-2 focus-visible:ring-brand/40 active:bg-secondary"
      >
        <HeaderProfileAvatar className="h-11 w-11 rounded-full object-cover" />
      </Drawer.Trigger>

      <Drawer.Backdrop variant="blur">
        <Drawer.Content placement="bottom">
          <Drawer.Dialog className="border-t border-border-default bg-overlay pb-[max(1rem,env(safe-area-inset-bottom))] text-overlay-foreground shadow-2xl">
            <Drawer.Handle />
            <Drawer.CloseTrigger aria-label="アカウントメニューを閉じる" />
            <Drawer.Header className="px-5 pb-3 pt-2">
              <Drawer.Heading className="text-lg font-semibold tracking-[-0.02em]">
                アカウント
              </Drawer.Heading>
            </Drawer.Header>
            <Drawer.Body className="space-y-2 px-4 pb-2">
              {ACCOUNT_LINKS.map(({ href, icon: Icon, label }) => (
                <Link
                  key={href}
                  className="flex min-h-14 items-center gap-3 rounded-xl border border-border-default bg-card px-3.5 py-3 text-sm font-semibold text-text-secondary outline-none transition-colors hover:bg-hover hover:text-text-primary focus-visible:ring-2 focus-visible:ring-brand/40"
                  href={href}
                  onClick={() => setIsDrawerOpen(false)}
                >
                  <Icon aria-hidden className="h-5 w-5 shrink-0" />
                  {label}
                </Link>
              ))}
            </Drawer.Body>
            <Drawer.Footer className="px-4 pt-2">
              {isConfirmingSignOut ? (
                <div className="w-full rounded-2xl bg-danger-soft p-3">
                  <p className="text-sm font-semibold text-danger-soft-foreground">ログアウトしますか？</p>
                  <p className="mt-1 text-xs leading-5 text-text-secondary">
                    この端末のセッションを終了します。
                  </p>
                  {signOutError && (
                    <p aria-live="polite" className="mt-2 text-xs leading-5 text-danger">
                      {signOutError}
                    </p>
                  )}
                  <div className="mt-3 grid grid-cols-2 gap-2">
                    <Button
                      fullWidth
                      isDisabled={isSigningOut}
                      onPress={() => {
                        setIsConfirmingSignOut(false)
                        setSignOutError(null)
                      }}
                      variant="secondary"
                    >
                      キャンセル
                    </Button>
                    <Button
                      fullWidth
                      isDisabled={isSigningOut}
                      onPress={() => void handleSignOut()}
                      variant="danger"
                    >
                      {isSigningOut ? "処理中..." : "ログアウト"}
                    </Button>
                  </div>
                </div>
              ) : (
                <Button
                  className="text-danger"
                  fullWidth
                  onPress={() => {
                    setIsConfirmingSignOut(true)
                    setSignOutError(null)
                  }}
                  variant="ghost"
                >
                  <LogOut aria-hidden />
                  ログアウト
                </Button>
              )}
            </Drawer.Footer>
          </Drawer.Dialog>
        </Drawer.Content>
      </Drawer.Backdrop>
    </Drawer>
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
