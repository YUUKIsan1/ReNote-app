// The worker and the network fallback return the same single-use, tab-local bridge.
export const PENDING_SHARE = "renote.share.pending"
export const SHARE_OWNER = "renote.share.owner"
export const SHARE_TTL = 10 * 60_000
const MAX_BYTES = 160 * 1024

async function readBody(request: Request) {
  const reader = request.body?.getReader()
  if (!reader) return null
  const decoder = new TextDecoder()
  let size = 0, body = ""
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > MAX_BYTES) {
        void reader.cancel().catch(() => {})
        return null
      }
      body += decoder.decode(value, { stream: true })
    }
    const input = new URLSearchParams(body + decoder.decode())
    const fields = new URLSearchParams()
    for (const key of ["title", "text", "url"]) fields.set(key, input.get(key) ?? "")
    // Form encoding escapes all HTML and JS delimiters, including </script>.
    return fields.toString()
  } finally { reader.releaseLock() }
}

export async function receiveShare(request: Request) {
  const headers = {
    "Cache-Control": "private, no-store",
    "Referrer-Policy": "no-referrer",
    "X-Robots-Tag": "noindex",
    "X-Content-Type-Options": "nosniff",
  }
  const origin = request.headers.get("Origin")
  const site = request.headers.get("Sec-Fetch-Site")
  // Next may normalize a loopback address to localhost. Use the browser-facing Host
  // only for an explicitly same-origin navigation, never a forwarded host.
  const url = new URL(request.url)
  const host = request.headers.get("Host")
  const sameOrigin = origin === url.origin || (site === "same-origin" && host && origin === url.protocol + "//" + host)
  if ((site && site !== "none" && site !== "same-origin") ||
      (origin && !sameOrigin && !(site === "none" && origin === "null"))) {
    return new Response(null, { status: 403, headers })
  }
  if (!/^application\/x-www-form-urlencoded(?:;|$)/i.test(request.headers.get("Content-Type") ?? "")) {
    return new Response(null, { status: 415, headers })
  }
  const body = await readBody(request).catch(() => null)
  if (body === null) return new Response("共有する内容を短くして、もう一度お試しください。", { status: 413, headers })
  const nonce = crypto.randomUUID().replaceAll("-", "")
  // No document content is displayed here. The normal /share page enforces app lock and owner checks.
  return new Response(`<!doctype html><meta charset="utf-8"><title>ReNote</title>
<script nonce="${nonce}">
try {
  sessionStorage.removeItem("${PENDING_SHARE}")
  const owner = localStorage.getItem("${SHARE_OWNER}")
  if (owner) sessionStorage.setItem("${PENDING_SHARE}", JSON.stringify({
    owner, expires: Date.now() + ${SHARE_TTL}, body: "${body}"
  }))
} catch {}
location.replace("/share")
</script>`, { headers: {
    ...headers,
    "Content-Type": "text/html; charset=utf-8",
    "Content-Security-Policy": `default-src 'none'; script-src 'nonce-${nonce}'; base-uri 'none'; frame-ancestors 'none'`,
  } })
}
