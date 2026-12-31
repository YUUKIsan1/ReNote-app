import { invalidateAssistant } from "./assistant-events.ts"
import { watchMemoInvalidations } from "@/lib/memos/memo-invalidation"
import { matchView, notifyViewRead, readCachedResponse, remember } from "@/lib/pwa/offline-views"
import { isQueueableSendFailure } from "@/lib/pwa/outbox"
import { createSupabaseBrowserClient } from "@/lib/supabase/client"
import {
  readPersistedSessionUserId,
  resolveOwnerUserId,
} from "@/lib/auth/session-owner"
import { createLoginPath, createRejoinPath, isPublicReaderPath } from "@/lib/auth/redirects"
import { resolveConfiguredApiBaseUrl } from "@/lib/api/api-routing"
import { withTimeout } from "@/lib/async/with-timeout"

let warnedLocalhostApiOnDeployedHost = false

function warnIfLocalhostApiOnDeployedHost(apiBaseUrl: string) {
  if (typeof window === "undefined" || warnedLocalhostApiOnDeployedHost) return
  const pageHost = window.location.hostname
  const isLocalPage = pageHost === "localhost" || pageHost === "127.0.0.1"
  const apiIsLocalhost =
    apiBaseUrl.includes("localhost") || apiBaseUrl.includes("127.0.0.1")
  if (isLocalPage || !apiIsLocalhost) return

  warnedLocalhostApiOnDeployedHost = true
  console.error(
    `[api] selected API URL is "${apiBaseUrl}" but this page is on ${pageHost}. ` +
      "Set the matching public API URL and redeploy Vercel.",
  )
}

export interface ApiError {
  code: string
  message: string
  details?: unknown
}

export class ApiException extends Error {
  constructor(
    public status: number,
    public error: ApiError,
  ) {
    super(error.message)
  }
}

const NETWORK_ERROR_PATTERN =
  /load failed|failed to fetch|networkerror|network request failed|fetch failed|aborted|econnrefused|enotfound/i

type BrowserSession = { access_token: string; user?: { id?: string } } | null

let browserSessionRead: Promise<BrowserSession> | null = null
let browserSessionCache: BrowserSession | undefined
let browserSessionCachedAt = 0
const BROWSER_SESSION_CACHE_MS = 4000
// auth-js only times out the lock acquire, not the work inside the lock.
const BROWSER_SESSION_READ_TIMEOUT_MS = 8000

export function invalidateBrowserSessionCache() {
  browserSessionRead = null
  browserSessionCache = undefined
  browserSessionCachedAt = 0
}

async function readBrowserSession(): Promise<BrowserSession> {
  if (
    browserSessionCache !== undefined &&
    Date.now() - browserSessionCachedAt < BROWSER_SESSION_CACHE_MS
  ) {
    return browserSessionCache
  }

  if (!browserSessionRead) {
    const supabase = createSupabaseBrowserClient()
    browserSessionRead = withTimeout(
      supabase.auth.getSession(),
      BROWSER_SESSION_READ_TIMEOUT_MS,
      "ログイン状態の確認がタイムアウトしました",
    )
      .then(({ data }) => {
        browserSessionCache = data.session
        browserSessionCachedAt = Date.now()
        return browserSessionCache
      })
      .finally(() => {
        browserSessionRead = null
      })
  }

  return browserSessionRead
}

// Synchronous peek at the last-read session: best-effort account identity for
// callers that cannot await (e.g. telemetry enqueue, page-unload flush).
// Null when the cache is empty; userId may still be null on a cached session.
export function peekBrowserSession(): {
  userId: string | null
  accessToken: string | null
} | null {
  const session = browserSessionCache
  if (!session) return null
  return { userId: session.user?.id ?? null, accessToken: session.access_token ?? null }
}

export function peekBrowserSessionUserId(): string | null {
  return peekBrowserSession()?.userId ?? null
}

// Awaitable variant for callers that must resolve the account identity before
// acting (the peek returns null while the first session read is in flight).
export async function readBrowserSessionUserId(): Promise<string | null> {
  const session = await readBrowserSession()
  return session?.user?.id ?? null
}

// Uncached subject read for code that decides data ownership or deletion —
// the offline outbox's queue filing and sign-out cleanup must not use the 4s
// API cache: an account switch inside that window would file B's draft under
// A, or wipe only the stale user's queue. auth.getSession() reads local
// storage, so it also works offline.
export async function readFreshBrowserSessionUserId(): Promise<string | null> {
  // Clearly offline: skip getSession() — an offline refresh retry can stall,
  // and the persisted session is the same storage getSession would read.
  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    return readPersistedBrowserSessionUserId()
  }
  return resolveOwnerUserId({
    getSessionUserId: async () => {
      try {
        // Same timeout as the cached read: an offline token refresh inside
        // getSession() can otherwise hold the auth lock and never resolve.
        const { data } = await withTimeout(
          createSupabaseBrowserClient().auth.getSession(),
          BROWSER_SESSION_READ_TIMEOUT_MS,
          "ログイン状態の確認がタイムアウトしました",
        )
        return data.session?.user?.id ?? null
      } catch {
        return null
      }
    },
    readPersistedUserId: readPersistedBrowserSessionUserId,
  })
}

type PersistedAuthStorage = {
  storageKey?: string
  storage?: { getItem(key: string): Promise<string | null> | string | null }
}

export function browserSessionStorageKey() {
  return (createSupabaseBrowserClient().auth as unknown as PersistedAuthStorage).storageKey
}

// auth.getSession() resolves to session=null when the stored session is
// expired and its token refresh fails offline (a retryable error keeps the
// session instead of wiping it). Reading the same persisted session the
// client itself uses — not the 4s cache — still yields the current subject,
// so an offline draft is filed under the right owner instead of being lost.
export async function readPersistedBrowserSessionUserId(): Promise<string | null> {
  try {
    const auth = createSupabaseBrowserClient()
      .auth as unknown as PersistedAuthStorage
    if (!auth.storageKey || typeof auth.storage?.getItem !== "function") return null
    return readPersistedSessionUserId(auth.storage, auth.storageKey)
  } catch {
    return null
  }
}

export function isNetworkErrorMessage(message: string): boolean {
  return NETWORK_ERROR_PATTERN.test(message.trim())
}

export function userFacingApiError(
  err: unknown,
  fallback = "リクエストに失敗しました",
): string {
  if (err instanceof ApiException) {
    const message = err.error.message || err.message
    if (isNetworkErrorMessage(message)) {
      return "サーバーに接続できませんでした"
    }
    if (err.status > 0 && !message.includes(`(HTTP ${err.status})`)) {
      return `${message || fallback} (HTTP ${err.status})`
    }
    return message || fallback
  }

  if (err instanceof Error) {
    if (isNetworkErrorMessage(err.message)) {
      return "サーバーに接続できませんでした"
    }
    return err.message.trim() || fallback
  }

  return fallback
}

function withHttpStatus(message: string, status: number): string {
  if (status <= 0 || message.includes(`(HTTP ${status})`)) return message
  return `${message} (HTTP ${status})`
}

function networkApiException(message = "サーバーに接続できませんでした"): ApiException {
  return new ApiException(0, {
    code: "network_error",
    message,
  })
}

function normalizeApiError(body: unknown, fallbackMessage: string): ApiError {
  if (!body || typeof body !== "object") {
    return { code: "unknown", message: fallbackMessage }
  }

  const error = (body as { error?: unknown }).error
  if (typeof error === "string" && error.trim()) {
    return { code: "unknown", message: error }
  }

  if (error && typeof error === "object") {
    const record = error as { code?: unknown; message?: unknown; details?: unknown }
    const message =
      typeof record.message === "string" && record.message.trim()
        ? record.message
        : fallbackMessage
    return {
      code: typeof record.code === "string" && record.code.trim() ? record.code : "unknown",
      message,
      details: record.details,
    }
  }

  return { code: "unknown", message: fallbackMessage }
}

async function readJsonBody<T>(response: Response): Promise<T> {
  try {
    return (await response.json()) as T
  } catch (err) {
    if (err instanceof SyntaxError) {
      throw new ApiException(response.status, {
        code: "invalid_response",
        message: "サーバーからの応答を読み取れませんでした",
      })
    }
    throw networkApiException()
  }
}

/**
 * Client Component/browser-only API wrapper.
 *
 * It reads the Supabase session from browser storage via
 * createSupabaseBrowserClient(), so Server Components and Route Handlers should
 * use a server-side API helper instead of calling this function directly.
 * When the API rejects the token, the browser is redirected to /login with the
 * current location preserved as next.
 */
export async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  if (typeof indexedDB !== "undefined" && matchView(path)) {
    const owner = await readFreshBrowserSessionUserId()
    if (owner) return apiFetchForOwner(path, owner, init)
  }
  let session: BrowserSession = null
  try {
    session = await readBrowserSession()
  } catch {
    throw networkApiException(
      "ログイン状態を確認できませんでした。再読み込みしてください。",
    )
  }

  return apiFetchWithSession(path, init, session)
}

export const SESSION_MISMATCH_CODE = "session_mismatch"

export function isSessionMismatchError(error: unknown): boolean {
  return (
    error instanceof ApiException &&
    error.status === 0 &&
    error.error.code === SESSION_MISMATCH_CODE
  )
}

// Sends an authenticated request only when the LIVE session's subject is the
// expected owner — read fresh via auth.getSession() (no 4s cache), verified,
// and used as the bearer in one step, so owner check and token selection can
// never diverge across a cache-expiry or account-switch boundary. A mismatch
// throws session_mismatch before any fetch: callers must keep their data.
export async function apiFetchForOwner<T>(path: string, owner: string, init?: RequestInit, networkOnly = false): Promise<T> {
  const target = matchView(path)
  if (!target) return apiFetchLiveForOwner(path, owner, init)
  const changes = target.kind === "memos" ? watchMemoInvalidations(owner) : undefined
  const method = init?.method ?? "GET"
  // The final owner lookup can itself span a protection notification.
  const finish = (result: T, staleSingle = false): T => {
    if (!changes || !result || typeof result !== "object") return result
    if (staleSingle || ("memo" in result && changes.stale(result.memo))) {
      if (method === "GET") throw new ApiException(409, { code: "memo_invalidated", message: "メモの保護状態が変わりました。" })
      return { ...result, memo: null }
    }
    if ("memos" in result && Array.isArray(result.memos) && result.memos.some(changes.stale)) {
      return { ...result, memos: result.memos.filter(row => !changes.stale(row)) }
    }
    return result
  }
  const started = Date.now()
  const assertOwner = async () => {
    if (await readFreshBrowserSessionUserId() !== owner)
      throw new ApiException(0, { code: SESSION_MISMATCH_CODE, message: "アカウントが変わりました" })
  }
  try {
    if (typeof indexedDB === "undefined") return finish(await apiFetchLiveForOwner<T>(path, owner, init))
    if (navigator.onLine === false) throw networkApiException()
    const data = await apiFetchLiveForOwner<T>(path, owner, init)
    await assertOwner()
    const filtered = await remember(owner, path, data, method, started).catch(() => {
      if (target.kind !== "memos" || !data || typeof data !== "object") return
      const rows = "memos" in data && Array.isArray(data.memos) ? data.memos : "memo" in data ? [data.memo] : []
      if (!rows.some(row => row && !row.locked)) return
      if (method !== "GET" && target.action !== "search") return null
      // Never turn a storage failure into a legitimate zero or an offline hit.
      throw new ApiException(0, { code: "memo_cache_unavailable", message: "メモの保護状態を確認できませんでした。" })
    })
    await assertOwner()
    const result = finish(filtered ? { ...data, memos: filtered } : data, filtered === null)
    if (method === "GET" && !networkOnly) notifyViewRead(path, null)
    return result
  } catch (error) {
    if (method === "GET" && error instanceof ApiException && [403, 404].includes(error.status)) {
      await remember(owner, path, undefined, "DELETE").catch(() => {})
    }
    if (networkOnly || method !== "GET" || !isQueueableSendFailure(error)) throw error
    const cached = await readCachedResponse(owner, path).catch(() => null)
    if (!cached) throw error
    await assertOwner()
    notifyViewRead(path, cached.savedAt)
    return finish(cached.data as T)
  } finally {
    changes?.close()
  }
}

// Conflict checks must reach the server even if a local copy is available.
async function apiFetchLiveForOwner<T>(
  path: string,
  expectedUserId: string,
  init?: RequestInit,
): Promise<T> {
  if (typeof window === "undefined") {
    throw new Error("apiFetchForOwner is browser-only.")
  }

  let session: BrowserSession = null
  try {
    const { data } = await withTimeout(
      createSupabaseBrowserClient().auth.getSession(),
      BROWSER_SESSION_READ_TIMEOUT_MS,
      "ログイン状態の確認がタイムアウトしました",
    )
    session = data.session
  } catch {
    throw networkApiException(
      "ログイン状態を確認できませんでした。再読み込みしてください。",
    )
  }

  if (session?.user?.id !== expectedUserId) {
    throw new ApiException(0, {
      code: SESSION_MISMATCH_CODE,
      message: "ログイン中のアカウントが変わりました。再読み込みしてください",
    })
  }

  return apiFetchWithSession(path, init, session)
}

// A non-persisted password reauthentication is used only for initial Bot key enrollment.
// Recheck the current browser owner; never let a late result replace the normal session.
export async function apiFetchForReauthenticatedBotOwner<T>(
  path: string,
  expectedUserId: string,
  freshSession: { access_token: string; user: { id: string } },
  init: RequestInit,
): Promise<T> {
  if (
    !/^\/api\/v1\/bot\/passkeys\/registration\/(?:authorize|finish)$/.test(
      path,
    ) ||
    init.method !== "POST"
  ) {
    throw new Error("Invalid Bot registration request")
  }
  const { data } = await withTimeout(
    createSupabaseBrowserClient().auth.getSession(),
    BROWSER_SESSION_READ_TIMEOUT_MS,
  )
  if (
    data.session?.user.id !== expectedUserId ||
    freshSession.user.id !== expectedUserId
  ) {
    throw new ApiException(0, {
      code: SESSION_MISMATCH_CODE,
      message: "アカウントが変わりました。最初からやり直してください。",
    })
  }
  init.signal?.throwIfAborted()
  return apiFetchWithSession(
    path,
    { ...init, cache: "no-store", credentials: "omit" },
    freshSession,
  )
}

async function apiFetchWithSession<T>(
  path: string,
  init: RequestInit | undefined,
  session: BrowserSession,
): Promise<T> {
  if (typeof window === "undefined") {
    throw new Error("apiFetch is browser-only. Use a server-side API helper on the server.")
  }

  const apiBaseUrl = resolveConfiguredApiBaseUrl(path, init)
  warnIfLocalhostApiOnDeployedHost(apiBaseUrl)

  const headers = new Headers(init?.headers)

  if (!headers.has("Content-Type") && init?.body) {
    headers.set("Content-Type", "application/json")
  }
  if (session) {
    headers.set("Authorization", `Bearer ${session.access_token}`)
  }

  const sendRequest = async (): Promise<Response> => {
    try {
      return await fetch(`${apiBaseUrl}${path}`, {
        ...init,
        headers,
      })
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") {
        throw new ApiException(0, {
          code: "aborted",
          message: "リクエストがキャンセルされました",
        })
      }
      throw networkApiException()
    }
  }

  const response = await sendRequest()

  if (!response.ok) {
    const body = await readJsonBody<unknown>(response).catch(() => null)
    const error = normalizeApiError(
      body,
      response.statusText || `リクエストに失敗しました (HTTP ${response.status})`,
    )
    // Only the two detail views can render a locked metadata response.
    if (response.status === 403 && error.code === "protection_locked" &&
      (init?.method ?? "GET") === "GET" && /^\/api\/v1\/(documents|memos)\/\d+$/.test(path)) {
      const { document, memo } = body as { document?: Record<string, unknown>; memo?: Record<string, unknown> }
      if (document?.locked === true && document.protection_enabled && document.body === "" && document.excerpt === "")
        return { document } as T
      if (memo?.locked === true && memo.protection_enabled && memo.memo_text === memo.protection_label)
        return { memo } as T
    }
    if (isNetworkErrorMessage(error.message)) {
      error.message = "サーバーに接続できませんでした"
    } else {
      error.message = withHttpStatus(error.message, response.status)
    }

    // A withdrawn account that signed back in carries a valid session but
    // must pass the "create a new account" screen instead of provisioning a
    // fresh account silently.
    if (
      error.code === "rejoin_required" &&
      typeof window !== "undefined" &&
      window.location.pathname !== "/rejoin"
    ) {
      const next = `${window.location.pathname}${window.location.search}`
      window.location.assign(createRejoinPath(next))
    }

    // 401 with no browser session → login. A 401 with a session means a real
    // token mismatch (the Workers API provisions missing users rows itself).
    if (response.status === 401 && typeof window !== "undefined") {
      invalidateBrowserSessionCache()
      if (session) {
        error.code = "api_auth_rejected"
        error.message = withHttpStatus(
          "APIがトークンを拒否しました。Render の SUPABASE_JWT_SECRET と NEXT_PUBLIC_SUPABASE_URL が Vercel と同じ Supabase プロジェクトか確認してください",
          response.status,
        )
        console.error("[api] 401 with active Supabase session", {
          apiBaseUrl,
        })
      } else if (!isPublicReaderPath(window.location.pathname)) {
        const next = `${window.location.pathname}${window.location.search}`
        window.location.assign(createLoginPath(next))
      }
    }

    throw new ApiException(response.status, error)
  }

  if ((process.env.NEXT_PUBLIC_APP_AI_ENABLED === "true" || process.env.NEXT_PUBLIC_AI_USAGE_ENABLED === "true") && init?.method && init.method !== "GET" &&
      !(path === "/api/v1/tasks" && init.method === "POST") &&
      /^\/api\/v1\/(?:tasks|projects|documents|memos|focus_sessions|account)(?:[/?]|$)/.test(path)) {
    invalidateAssistant()
  }
  if (response.status === 204) return undefined as T
  return readJsonBody<T>(response)
}
