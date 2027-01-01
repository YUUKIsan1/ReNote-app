import { readFreshBrowserSessionUserId } from "@/lib/api/client"
import { createSupabaseBrowserClient } from "@/lib/supabase/client"
import { SHARE_OWNER } from "./handoff"

// A missing initial session can arrive before or after the offline owner read.
// Suspend the editor synchronously, then check again outside the auth callback.
// A newer event, another tab or unmount must always win over a late read.
export function watchShareSession(
  update: (owner: string | null | undefined, signedOut: boolean) => void,
  mode: "editor" | "warmup",
) {
  let revision = 0
  let active = true
  const check = async (version: number) => {
    if (!active || version !== revision) return
    const owner = await readFreshBrowserSessionUserId().catch(() => null)
    if (active && version === revision) update(owner, false)
  }
  const { data } = createSupabaseBrowserClient().auth.onAuthStateChange((event, session) => {
    if (!active) return
    const version = ++revision
    if (event === "SIGNED_OUT") update(null, true)
    else if (session?.user.id) update(session.user.id, false)
    else {
      update(undefined, false)
      queueMicrotask(() => { void check(version) })
    }
  })
  const changed = (event: StorageEvent) => {
    if (event.key !== null && event.key !== SHARE_OWNER) return
    ++revision
    // Warmup publishes the marker. Never write it back in response to another tab.
    if (mode === "warmup") return
    if (!event.newValue) update(null, true)
    else {
      update(undefined, false)
      void check(revision)
    }
  }
  window.addEventListener("storage", changed)
  if (mode === "editor" && revision === 0) void check(revision)
  return () => {
    active = false
    window.removeEventListener("storage", changed)
    data.subscription.unsubscribe()
  }
}
