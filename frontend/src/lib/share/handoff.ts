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
  // Keep rejection pages usable even offline. Only fixed text and a clean GET
  // destination go into the response, never the submitted form or its URL.
  function reject(status: 403 | 413 | 415) {
    const reason = {
      403: "この送信元からは共有できません。",
      413: "共有する内容が長すぎます。内容を短くしてもう一度お試しください。",
      415: "この形式の共有には対応していません。",
    }[status]
    return new Response(`<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>共有内容を受け取れませんでした | ReNote</title>
<style>
  body { margin:0; min-height:100vh; min-height:100dvh; display:grid; place-items:center;
    background:#0b0d0c; color:#f1ede3; font:1rem/1.6 system-ui,sans-serif; text-align:center }
  main { padding:24px; max-width:24rem }
  h1 { margin:0; font-size:1.125rem; text-wrap:balance }
  p { margin:12px 0 24px; color:#b8bbb4; font-size:.875rem }
  a { display:inline-flex; align-items:center; min-height:44px; padding:0 20px;
    border-radius:8px; background:#82d5aa; color:#0b0d0c; font-weight:600; text-decoration:none }
  a:focus-visible { outline:2px solid #82d5aa; outline-offset:4px }
</style>
</head>
<body><main>
  <h1>共有内容を受け取れませんでした</h1>
  <p>${reason}共有画面で本文やリンクを貼り付けることもできます。</p>
  <a href="/share">共有画面に戻る</a>
</main></body>
</html>`, {
      status,
      headers: {
        ...headers,
        "Content-Type": "text/html; charset=utf-8",
        "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
      },
    })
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
    return reject(403)
  }
  if (!/^application\/x-www-form-urlencoded(?:;|$)/i.test(request.headers.get("Content-Type") ?? "")) {
    return reject(415)
  }
  const body = await readBody(request).catch(() => null)
  if (body === null) return reject(413)
  const nonce = crypto.randomUUID().replaceAll("-", "")
  // No document content is displayed here. The normal /share page enforces app lock and owner checks.
  return new Response(`<!doctype html><meta charset="utf-8"><title>ReNote</title>
<script nonce="${nonce}">
try {
  sessionStorage.removeItem("${PENDING_SHARE}")
  const owner = localStorage.getItem("${SHARE_OWNER}")
  if (owner) sessionStorage.setItem("${PENDING_SHARE}", JSON.stringify({
    id: crypto.randomUUID(), owner, expires: Date.now() + ${SHARE_TTL}, body: "${body}"
  }))
} catch {}
location.replace("/share")
</script>`, { headers: {
    ...headers,
    "Content-Type": "text/html; charset=utf-8",
    "Content-Security-Policy": `default-src 'none'; script-src 'nonce-${nonce}'; base-uri 'none'; frame-ancestors 'none'`,
  } })
}
