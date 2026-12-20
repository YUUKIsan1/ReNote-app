type SupabaseUserResult<TUser> = {
  data: {
    user: TUser | null
  }
}

type SupabaseAuthSource<TUser> = {
  auth: {
    getUser(): Promise<SupabaseUserResult<TUser>>
  }
}

export async function getUserWithTimeout<TUser>(
  supabase: SupabaseAuthSource<TUser>,
  timeoutMs = getAuthTimeoutMs(),
): Promise<TUser | null> {
  let timeoutId: ReturnType<typeof setTimeout> | undefined

  try {
    const timeout = new Promise<null>((resolve) => {
      timeoutId = setTimeout(() => resolve(null), timeoutMs)
    })
    const result = await Promise.race([supabase.auth.getUser(), timeout])

    return result?.data.user ?? null
  } catch {
    return null
  } finally {
    if (timeoutId) clearTimeout(timeoutId)
  }
}

function getAuthTimeoutMs(): number {
  const configured = Number(process.env.SUPABASE_AUTH_TIMEOUT_MS)
  if (Number.isFinite(configured) && configured > 0) return configured

  // Keep server/data-path auth snappy; proxy no longer uses getUser on every hop.
  return process.env.NODE_ENV === "development" ? 1200 : 2000
}
