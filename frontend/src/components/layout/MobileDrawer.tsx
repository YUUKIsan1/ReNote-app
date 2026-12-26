"use client"

import { ActionLabel } from "@/components/common/ActionFeedback"
import { Button } from "@heroui/react/button"
import { Drawer } from "@heroui/react/drawer"
import { LogOut, Search } from "lucide-react"
import Link from "next/link"
import { usePathname } from "next/navigation"
import { useCallback, useEffect, useId, useRef, useState } from "react"
import { GlobalSearch } from "@/components/layout/GlobalSearch"
import { HeaderProfileAvatar, useHeaderProfile } from "@/components/layout/HeaderProfileAvatar"
import { isPostsEnabled } from "@/lib/launch-flags"
import { mobileDrawerSections } from "@/components/layout/mobile-drawer-items"
import { useNotifications } from "@/hooks/useNotifications"
import { fetchMeProfile } from "@/lib/api/me"
import { signOutAndRedirect } from "@/lib/auth/sign-out-client"
import { PROFILE_UPDATED_EVENT } from "@/lib/profile/events"
import type { MeUser } from "@/types/me"

const row = "flex w-full min-h-12 items-center gap-4 rounded-xl px-3 py-2 text-base font-medium outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-brand/40 active:bg-secondary"
const item = `${row} text-text-primary aria-[current=page]:bg-brand-muted aria-[current=page]:text-brand-light`

export function MobileDrawer() {
  return <GlobalSearch trigger={DrawerMenu} />
}

function DrawerMenu({ openSearch }: { openSearch: () => void }) {
  const pathname = usePathname()
  const avatar = useHeaderProfile()
  const { unreadCount } = useNotifications()
  const unreadId = useId()
  const [openedAt, setOpenedAt] = useState<string | null>(null)
  const open = openedAt === pathname
  const [profile, setProfile] = useState<Pick<MeUser, "display_name" | "username"> | null>(null)
  const [requested, setRequested] = useState(false)
  const searchAfterClose = useRef<(() => void) | null>(null)

  if (openedAt !== null && !open) setOpenedAt(null)

  useEffect(() => {
    if (!requested) return
    let active = true
    const load = () => {
      fetchMeProfile()
        .then(({ display_name, username }) => {
          if (active) setProfile({ display_name, username })
        })
        .catch(() => {
          if (active) setProfile(null)
        })
    }
    load()
    window.addEventListener(PROFILE_UPDATED_EVENT, load)
    return () => {
      active = false
      window.removeEventListener(PROFILE_UPDATED_EVENT, load)
    }
  }, [requested])

  useEffect(() => {
    const close = () => {
      searchAfterClose.current = null
      setOpenedAt(null)
    }
    window.addEventListener("popstate", close)
    return () => window.removeEventListener("popstate", close)
  }, [])

  function changeOpen(next: boolean) {
    setOpenedAt(next ? pathname : null)
    if (next) setRequested(true)
  }

  // React Aria keeps the modal mounted during its exit animation. Wait for
  // the panel to leave the DOM before handing focus to the search dialog.
  const panelRef = useCallback((panel: HTMLElement | null) => {
    if (!panel && searchAfterClose.current) {
      const showSearch = searchAfterClose.current
      searchAfterClose.current = null
      requestAnimationFrame(showSearch)
    }
  }, [])

  return (
    <Drawer isOpen={open} onOpenChange={changeOpen}>
      <Drawer.Trigger
        aria-label="メニューを開く"
        aria-describedby={unreadCount > 0 ? unreadId : undefined}
        aria-haspopup="dialog"
        aria-expanded={open}
        className="relative grid h-11 w-11 place-items-center rounded-full text-sm font-medium text-text-primary outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-brand/40"
      >
        <HeaderProfileAvatar profile={avatar} className="h-9 w-9 rounded-full border border-border-default object-cover" />
        {unreadCount > 0 && (
          <span className="pointer-events-none absolute right-1 top-1 size-2.5 rounded-full bg-notification-unread ring-2 ring-card">
            <span id={unreadId} className="sr-only">通知、未読 {unreadCount} 件</span>
          </span>
        )}
      </Drawer.Trigger>

      <Drawer.Backdrop className="md:hidden">
        <Drawer.Content placement="left">
          <Drawer.Dialog
            render={props => <section {...props} role="dialog" aria-modal="true" />}
            className="w-[85vw] max-w-80 bg-card p-0 text-text-primary"
          >
            <Drawer.Heading className="sr-only">メニュー</Drawer.Heading>
            <Drawer.Body className="m-0 flex flex-col px-3 pt-[max(1rem,env(safe-area-inset-top))] pb-[max(1rem,env(safe-area-inset-bottom))]">
              <div className="flex items-start gap-2 px-2 pb-5">
                <Link href="/me" aria-label="プロフィールを開く" onClick={() => changeOpen(false)}
                  className="flex min-h-11 min-w-0 flex-1 flex-col items-start rounded-lg focus-visible:outline-brand">
                  <HeaderProfileAvatar profile={avatar} className="h-14 w-14 rounded-full border border-border-default object-cover text-lg font-medium text-text-primary" />
                  {profile?.display_name && <span className="mt-3 max-w-full truncate text-lg font-bold text-text-primary">{profile.display_name}</span>}
                  {profile?.username && <span className="max-w-full truncate text-sm text-text-secondary">@{profile.username}</span>}
                </Link>
                <Drawer.CloseTrigger aria-label="メニューを閉じる" className="static h-11 w-11 shrink-0 rounded-full text-text-secondary hover:bg-hover" />
              </div>
              <nav ref={panelRef} aria-label="メニュー" className="flex flex-1 flex-col gap-5">
                {mobileDrawerSections.map(section => (
                  <div key={section.id} className={`space-y-1 border-t border-border-default pt-3 ${section.id === "utilities" ? "mt-auto" : ""}`}>
                    {section.items.filter(entry => isPostsEnabled() || !("href" in entry) || (entry.href !== "/posts" && entry.href !== "/me/posts")).map(entry => {
                      if ("action" in entry) {
                        if (entry.action === "logout") return <SignOut key={entry.action} />
                        return (
                          <button key={entry.action} type="button" className={item} aria-haspopup="dialog"
                            onClick={() => {
                              searchAfterClose.current = openSearch
                              changeOpen(false)
                            }}>
                            <Search aria-hidden className="size-5 shrink-0" />全体検索
                          </button>
                        )
                      }
                      const { href, icon: Icon, label } = entry
                      const unread = href === "/inbox" && unreadCount > 0
                      return (
                        <Link key={href} href={href} onClick={() => changeOpen(false)} className={item}
                          aria-current={pathname === href ? "page" : undefined}
                          aria-label={unread ? `通知、未読 ${unreadCount} 件` : undefined}>
                          <Icon aria-hidden className="size-5 shrink-0" />
                          {label}
                          {unread && <span aria-hidden className="ml-auto size-2 rounded-full bg-notification-unread" />}
                        </Link>
                      )
                    })}
                  </div>
                ))}
              </nav>
            </Drawer.Body>
          </Drawer.Dialog>
        </Drawer.Content>
      </Drawer.Backdrop>
    </Drawer>
  )
}

function SignOut() {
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

  if (!isConfirmingSignOut) {
    return (
      <button className={`${row} text-danger`} type="button" onClick={() => setIsConfirmingSignOut(true)}>
        <LogOut aria-hidden className="size-5 shrink-0" />ログアウト
      </button>
    )
  }
  return (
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
          className="action-secondary"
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
          aria-busy={isSigningOut}
          className="action-danger"
          fullWidth
          isDisabled={isSigningOut}
          onPress={() => void handleSignOut()}
          variant="danger"
        >
          <ActionLabel busy={isSigningOut} pendingText="処理中…">ログアウト</ActionLabel>
        </Button>
      </div>
    </div>
  )
}
