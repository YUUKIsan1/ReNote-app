"use client"

import { useEffect, useLayoutEffect, useState, type ReactNode } from "react"
import { usePathname } from "next/navigation"
import { readFreshBrowserSessionUserId } from "@/lib/api/client"
import { createSupabaseBrowserClient } from "@/lib/supabase/client"
import { lockablePath } from "@/lib/auth/app-lock/policy"
import { observeLock, type LockView } from "@/lib/auth/app-lock/session"
import { AppLockScreen } from "./AppLockScreen"

export function AppLockBoundary({ children }: { children: ReactNode }) {
  const eligible = lockablePath(usePathname())
  const [view, setView] = useState<LockView | null>()
  // Start on the first private route and stay subscribed even across public detours.
  const [started, setStarted] = useState(eligible)
  if (eligible && !started) setStarted(true)

  useEffect(() => {
    if (!started) return
    let active = true
    let owner: string | null | undefined
    let stop: (() => void) | undefined
    let revision = 0
    function select(id: string | null) {
      if (!active || id === owner) return
      stop?.()
      owner = id
      if (id) stop = observeLock(id, setView)
      else setView(null)
    }
    function resolve() {
      const request = ++revision
      // Includes the persisted session used by OfflineLibrary if refresh fails offline.
      void readFreshBrowserSessionUserId().then(id => {
        if (revision === request) select(id)
      })
    }
    const { data } = createSupabaseBrowserClient().auth.onAuthStateChange((event, session) => {
      revision++
      if (session || event === "SIGNED_OUT") select(session?.user.id ?? null)
      else queueMicrotask(resolve)
    })
    resolve()
    return () => {
      active = false
      data.subscription.unsubscribe()
      stop?.()
    }
  }, [started])

  useLayoutEffect(() => {
    if (!document.hidden) delete document.documentElement.dataset.lockAway
  }, [view])

  // On private routes the server already emits the cover and inert subtree.
  // Keep the mounted shell (including draft editors) when locking again.
  const covered = eligible && (view === undefined || view?.locked === true)
  return <>
    <div className="contents" data-lock-surface={eligible || undefined} data-lock-covered={covered || undefined}
      inert={covered} aria-hidden={covered || undefined}>
      {children}
    </div>
    {covered && view && <AppLockScreen key={view.owner + ":" + view.attempt} view={view} />}
  </>
}
