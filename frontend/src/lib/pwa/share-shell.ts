import { createLoginPath } from "../auth/redirects.ts"
import { NAVIGATION_HARD_TIMEOUT_MS, withHardTimeout } from "./sw-routes.ts"

export function shareShellKey(request: Request): string {
  const url = new URL(request.url)
  url.search = request.headers.get("RSC") === "1" ? "?__rsc=1" : ""
  url.hash = ""
  url.pathname = "/share"
  return url.href
}

export function shareShellRequest(request: Request): Request {
  const url = new URL(shareShellKey(request))
  url.search = ""
  const headers = new Headers(request.headers)
  for (const name of ["Referer", "Next-Url", "Next-Router-State-Tree"]) headers.delete(name)
  return new Request(url, { headers, credentials: "same-origin", cache: "no-store", redirect: "manual", referrerPolicy: "no-referrer" })
}

type ShellStore = {
  fetch: (request: Request) => Promise<Response>
  match: (key: string) => Promise<Response | undefined>
  put: (key: string, response: Response) => Promise<void>
}

/** Cache only a query-free shell; private navigation data never reaches fetch or CacheStorage. */
export async function handleShareShell(request: Request, store: ShellStore, timeoutMs = NAVIGATION_HARD_TIMEOUT_MS): Promise<Response> {
  const key = shareShellKey(request)
  const clean = shareShellRequest(request)
  try {
    const response = await withHardTimeout(store.fetch(clean), timeoutMs)
    const location = response.headers.get("Location")
    if (response.type === "opaqueredirect" || (location && new URL(location, clean.url).pathname === "/login" && response.status >= 300 && response.status < 400)) {
      const original = new URL(request.url)
      return Response.redirect(new URL(createLoginPath(original.pathname + original.search), original.origin), 307)
    }
    const contentType = response.headers.get("Content-Type") ?? ""
    const expectedType = request.headers.get("RSC") === "1" ? "text/x-component" : "text/html"
    if (!response.ok || response.redirected || (response.url && response.url !== clean.url) || !contentType.startsWith(expectedType)) {
      throw new Error("share shell unavailable")
    }
    // Storage failure must not prevent opening the online shell. There are at most two keys.
    await store.put(key, response.clone()).catch(() => {})
    return response
  } catch (error) {
    const cached = await store.match(key).catch(() => undefined)
    if (cached) return cached
    throw error
  }
}
