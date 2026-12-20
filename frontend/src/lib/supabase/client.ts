import { createBrowserClient } from "@supabase/ssr"
import { requireSupabasePublicEnv } from "@/lib/supabase/env"

function createClient() {
  const { url, anonKey } = requireSupabasePublicEnv()
  return createBrowserClient(url, anonKey)
}

type BrowserClient = ReturnType<typeof createClient>

let browserClient: BrowserClient | undefined

export function createSupabaseBrowserClient() {
  // @supabase/ssr already caches in the browser; keep an explicit
  // module cache so callers share one typed instance.
  if (typeof window === "undefined") {
    return createClient()
  }

  browserClient ??= createClient()
  return browserClient
}
