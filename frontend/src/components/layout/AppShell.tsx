"use client"

// Side effect: install the popstate gate before the Next.js router hydrates.
import "@/lib/navigation/history-guard"

import { Suspense, useEffect, useState } from "react"
import dynamic from "next/dynamic"
import { usePathname } from "next/navigation"
import { MobileHeader, MobileNavigation } from "@/components/layout/MobileAppChrome"
import { Sidebar, TopBar } from "@/components/layout/Sidebar"
import { QuickMemoProvider } from "@/components/memos/QuickMemoProvider"
import { BotRequestDockProvider } from "@/components/bot/BotRequestDockProvider"
import { TaskPopupProvider } from "@/components/tasks/TaskPopupProvider"
import { OnboardingGate } from "@/components/onboarding/OnboardingGate"
import { NotificationsProvider } from "@/lib/notifications-context"
import { GuestGateProvider } from "@/lib/auth/guest-gate"
import { TaskCreateDock } from "@/components/tasks/TaskCreateDock"
import { isPublicReaderPath } from "@/lib/auth/redirects"
import { createSupabaseBrowserClient } from "@/lib/supabase/client"
import { FocusNavigationContext } from "@/lib/channels/focus-navigation"
import { useIsDesktop } from "@/lib/use-is-desktop"
import { useMobileKeyboardOpen } from "@/lib/navigation/mobile-keyboard"
import { JournalReminderProvider } from "@/components/journal/JournalReminderProvider"
import { isShelllessPath } from "@/lib/app-shell-paths"
import { RouteLoadingSkeleton } from "@/components/common/RouteLoadingSkeleton"
import { OutboxStatusBar } from "@/components/common/OutboxStatusBar"

const CreateFab = dynamic(
  () => import("@/components/dashboard/CreateFab").then((mod) => mod.CreateFab),
  { ssr: false, loading: () => null },
)

const QUICK_MEMO_HIDDEN_PATHS = ["/calendar", "/journal"]

export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname()
  const isDesktop = useIsDesktop()
  const keyboardOpen = useMobileKeyboardOpen()
  const [hasSession, setHasSession] = useState<boolean | null>(null)
  const [sessionUserId, setSessionUserId] = useState<string | null>(null)

  // Drop private page state on account switches, without remounting on the first session read.
  const [accountRevision, setAccountRevision] = useState(0)
  const isShelllessPage = isShelllessPath(pathname)
  const isReaderPage = isPublicReaderPath(pathname)
  const [focusActive, setFocusActive] = useState(false)
  const isFocusPage = /^\/channels\/[^/]+\/focus\/?$/.test(pathname)
  const hideNavigation = isFocusPage && focusActive
  const showCreateFab =
    !QUICK_MEMO_HIDDEN_PATHS.some((path) => pathname === path || pathname.startsWith(`${path}/`)) &&
    !isFocusPage

  useEffect(() => {
    if (isShelllessPage) return

    let active = true
    const supabase = createSupabaseBrowserClient()

    let displayed: string | null | undefined
    function updateSession(session: Awaited<ReturnType<typeof supabase.auth.getSession>>["data"]["session"]) {
      if (!active) return
      const next = session?.user.id ?? null
      if (displayed !== undefined && displayed !== next) setAccountRevision(n => n + 1)
      displayed = next
      setHasSession(Boolean(session))
      setSessionUserId(session?.user.id ?? null)
    }

    supabase.auth
      .getSession()
      .then(({ data }) => {
        if (displayed === undefined) updateSession(data.session)
      })
      .catch(() => {
        if (displayed === undefined) updateSession(null)
      })

    const { data: authListener } = supabase.auth.onAuthStateChange((_event, session) => {
      updateSession(session)
    })

    return () => {
      active = false
      authListener.subscription.unsubscribe()
    }
  }, [isShelllessPage])

  // A streaming fallback would send HTTP 200 before the event lookup can
  // return notFound(). Keep the loading skeleton for all other routes.
  const content = pathname.startsWith("/t/") || pathname.startsWith("/e/") || pathname.startsWith("/s/") ? children : (
    <Suspense fallback={<RouteLoadingSkeleton />}>{children}</Suspense>
  )
  if (isShelllessPage) {
    return <>{content}</>
  }

  // Only public reader routes start locked while the session is unresolved.
  // Protected app routes are already guarded by proxy, so keep their existing chrome stable.
  const isGuest = hasSession === false || (isReaderPage && hasSession === null)

  return (
    <GuestGateProvider key={accountRevision} isGuest={isGuest}>
      <QuickMemoProvider>
        <OnboardingGate enabled={!isGuest}>
          <NotificationsProvider>
            <JournalReminderProvider active={!isGuest && Boolean(sessionUserId)} userId={sessionUserId}>
              <BotRequestDockProvider owner={isGuest ? null : sessionUserId}>
              <TaskPopupProvider>
              <div data-keyboard-open={keyboardOpen || undefined} className="app-japanese-copy flex h-dvh max-h-dvh min-h-0 w-screen max-w-screen flex-col overflow-hidden bg-primary text-text-primary">
              {!hideNavigation && <TopBar />}
              {!hideNavigation && !isDesktop && <MobileHeader key={sessionUserId} />}
              {/* ヘッダーの下に流し込む（ヘッダーや safe-area を隠さない）。 */}
              {!hideNavigation && <OutboxStatusBar placement="inline" />}
              <div className="flex min-h-0 flex-1 overflow-hidden">
                {!isGuest && !hideNavigation ? (
                  <div
                    className={`relative hidden h-full min-h-0 shrink-0 md:block ${
                      isDesktop ? "" : "w-[252px]"
                    }`}
                  >
                    {isDesktop ? (
                      <div className="h-full">
                        <Suspense fallback={<div aria-hidden className="h-full w-[252px]" />}>
                          <Sidebar />
                        </Suspense>
                      </div>
                    ) : null}
                  </div>
                ) : null}
                <main
                  data-app-scroll
                  className={`app-canvas-grid relative min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain bg-primary md:pb-0 ${
                    isGuest || hideNavigation ? "pb-0" : "pb-[calc(4.5rem+env(safe-area-inset-bottom))]"
                  }`}
                >
                  <div
                    aria-hidden
                    className="pointer-events-none fixed inset-x-0 top-14 h-64 bg-[radial-gradient(circle_at_70%_0%,rgba(130,213,170,0.07),transparent_48%)] md:top-[3.75rem]"
                  />
                  <FocusNavigationContext.Provider value={setFocusActive}>{content}</FocusNavigationContext.Provider>
                </main>
              </div>
              {!isGuest && !hideNavigation ? (
                <>
                  <Suspense fallback={null}>
                    <MobileNavigation />
                  </Suspense>
                  <Suspense fallback={null}>
                    {pathname !== "/calendar" && <CreateFab allowCreateActions={showCreateFab} />}
                  </Suspense>
                  <TaskCreateDock />
                </>
              ) : null}
              </div>
              </TaskPopupProvider>
              </BotRequestDockProvider>
            </JournalReminderProvider>
          </NotificationsProvider>
        </OnboardingGate>
      </QuickMemoProvider>
    </GuestGateProvider>
  )
}
