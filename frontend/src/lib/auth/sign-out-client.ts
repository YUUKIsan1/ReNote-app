"use client"

import { SIGN_OUT_REDIRECT_PATH } from "@/lib/auth/sign-out"
import { readFreshBrowserSessionUserId } from "@/lib/api/client"
import { stopOfflineWrites } from "@/lib/pwa/offline-views"
import { clearListSnapshots, clearOutboxForUser } from "@/lib/pwa/outbox"
import { abortOutboxFlush } from "@/lib/pwa/outbox-sync"
import { createSupabaseBrowserClient } from "@/lib/supabase/client"
import { clearDeletedProjects } from "@/lib/projects/deleted-projects"
import { clearCreatedProjects } from "@/lib/projects/created-projects"
import { clearAllDocumentDrafts } from "@/lib/documents/unsaved-draft"
import { invalidateTaskCreateDrafts } from "@/lib/tasks/create-draft"
import { clearSearchHistory } from "@/lib/home/search-history"
import { observeShareAccount } from "@/lib/share/pending"
import { clearAppLock } from "@/lib/auth/app-lock/store"

type SignOutOptions = {
  redirectOnFailure?: boolean
}

async function clearBrowserSession() {
  try {
    await createSupabaseBrowserClient().auth.signOut({ scope: "local" })
  } catch {
    // The server session is already cleared when this runs after a successful request.
  }
}

// Defense in depth: runtime caches are designed not to hold private data, but
// a signed-out device should not keep any app cache regardless.
async function clearPwaRuntimeCaches(userId: string | null) {
  clearDeletedProjects()
  clearSearchHistory(userId)
  clearAppLock(userId)
  clearCreatedProjects()
  for (const name of ["localStorage", "sessionStorage"] as const) {
    try { clearAllDocumentDrafts(window[name]) } catch { /* Storage may be disabled. */ }
  }
  try {
    abortOutboxFlush()
    stopOfflineWrites()
    if (userId) await clearOutboxForUser(userId)
    else await clearListSnapshots()
    navigator.serviceWorker?.controller?.postMessage({
      type: "RENOTE_CLEAR_RUNTIME_CACHES",
    })
    if ("caches" in window) {
      const keys = await caches.keys()
      await Promise.all(
        keys
          .filter((key) => key.startsWith("renote-"))
          .map((key) => caches.delete(key)),
      )
    }
  } catch {
    // Cache cleanup failure must not block sign-out.
  }
}

export async function signOutAndRedirect(
  redirectTo = SIGN_OUT_REDIRECT_PATH,
  { redirectOnFailure = false }: SignOutOptions = {},
) {
  // Capture the account from the local session before the server clears the
  // auth cookies — afterwards there is no way to know whose outbox this was.
  const userId = await readFreshBrowserSessionUserId()
  abortOutboxFlush()

  try {
    const response = await fetch("/auth/sign-out", {
      method: "POST",
      cache: "no-store",
      credentials: "same-origin",
      headers: { Accept: "application/json" },
    })

    if (!response.ok) {
      throw new Error(`Sign out failed with status ${response.status}`)
    }
  } catch (error) {
    if (!redirectOnFailure) throw error
  }

  // Publish once on confirmed sign-out or forced recovery, even if this
  // tab has no draft and other tabs miss the auth event.
  observeShareAccount(null, true)
  invalidateTaskCreateDrafts()

  // Clear browser-managed session state after the server response has expired
  // the auth cookies. Awaited so the navigation cannot abort the cleanup and
  // leave a live session that bounces the user back into the app.
  await clearBrowserSession()
  await clearPwaRuntimeCaches(userId)

  window.location.replace(redirectTo)
}
