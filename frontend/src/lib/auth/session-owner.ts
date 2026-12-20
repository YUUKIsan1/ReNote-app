// Subject resolution for ownership decisions (offline outbox filing,
// sign-out cleanup). auth.getSession() resolves to session=null when the
// stored session is expired and its token refresh fails offline — a
// retryable error keeps the session instead of wiping it — so the owner
// falls back to the persisted session the auth client itself stores.

export async function resolveOwnerUserId(deps: {
  getSessionUserId: () => Promise<string | null>
  readPersistedUserId: () => Promise<string | null>
}): Promise<string | null> {
  const userId = await deps.getSessionUserId()
  if (userId) return userId
  return deps.readPersistedUserId()
}

export function sessionUserIdFromStoredJson(raw: string | null): string | null {
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as { user?: { id?: unknown } }
    return typeof parsed?.user?.id === "string" ? parsed.user.id : null
  } catch {
    return null
  }
}

export async function readPersistedSessionUserId(storage: {
  getItem(key: string): Promise<string | null> | string | null
}, storageKey: string): Promise<string | null> {
  try {
    return sessionUserIdFromStoredJson(await storage.getItem(storageKey))
  } catch {
    return null
  }
}
