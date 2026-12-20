export const SIGN_OUT_REDIRECT_PATH = "/"

export function getExpiredSupabaseAuthCookieInit() {
  return {
    path: "/",
    sameSite: "lax" as const,
    httpOnly: false,
    maxAge: 0,
    expires: new Date(0),
    secure: process.env.NODE_ENV === "production",
  }
}

function getSupabaseAuthCookiePrefix(supabaseUrl: string | undefined) {
  if (!supabaseUrl) return null

  try {
    const projectRef = new URL(supabaseUrl).hostname.split(".")[0]
    return projectRef ? `sb-${projectRef}-auth-token` : null
  } catch {
    return null
  }
}

export function isSupabaseAuthCookie(name: string, supabaseUrl: string | undefined) {
  const prefix = getSupabaseAuthCookiePrefix(supabaseUrl)

  if (!prefix) {
    return name.startsWith("sb-") && name.includes("-auth-token")
  }

  return name === prefix || name.startsWith(`${prefix}.`) || name.startsWith(`${prefix}-`)
}
