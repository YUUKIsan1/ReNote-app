/** Shared Supabase public env used by browser, server, and proxy. */
export function getSupabasePublicEnv(): { url: string; anonKey: string } {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim() ?? ""
  const anonKey =
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY?.trim() ||
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim() ||
    ""
  return { url, anonKey }
}

export function hasSupabasePublicEnv(): boolean {
  const { url, anonKey } = getSupabasePublicEnv()
  return Boolean(url && anonKey)
}

export function requireSupabasePublicEnv(): { url: string; anonKey: string } {
  const { url, anonKey } = getSupabasePublicEnv()
  if (!url || !anonKey) {
    throw new Error(
      "NEXT_PUBLIC_SUPABASE_URL / NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY are missing. Set them in Vercel Project Settings and redeploy. (legacy NEXT_PUBLIC_SUPABASE_ANON_KEY is also accepted)",
    )
  }
  return { url, anonKey }
}
