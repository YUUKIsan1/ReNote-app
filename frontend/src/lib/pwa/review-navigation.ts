import { NAVIGATION_TIMEOUT_SECONDS } from "./sw-routes"

// Review links are outside the app lock. Never bootstrap the private offline
// library on these URLs, even when the network is slow rather than offline.
export async function reviewNavigation({ request }: { request: Request }): Promise<Response> {
  // Abandon the pending request on timeout so it cannot block a same-URL retry.
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), NAVIGATION_TIMEOUT_SECONDS * 1000)
  try {
    const response = await fetch(request, { signal: controller.signal, cache: "no-store", referrerPolicy: "no-referrer" })
    if (response.status < 500) return response
  } catch {
    // Network errors can contain the private URL. Do not log or reflect it.
  } finally {
    clearTimeout(timer)
  }
  return new Response(offlineReview, {
    status: 503,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "private, no-store",
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      "Referrer-Policy": "no-referrer",
      "X-Robots-Tag": "noindex, nofollow",
    },
  })
}

// Self-contained, including the fallback colors from globals.css. An empty
// relative link retries the current URL without embedding its slug in HTML.
const offlineReview = `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>共有ページを開けませんでした | ReNote</title>
<style>
  body { margin:0; min-height:100vh; min-height:100dvh; display:grid; place-items:center;
    background:#0b0d0c; color:#f1ede3; font:1rem/1.6 system-ui,sans-serif; text-align:center }
  main { padding:24px; max-width:24rem }
  h1 { margin:0; font-size:1.125rem; text-wrap:balance }
  p { margin:12px 0 24px; color:#b8bbb4; font-size:.875rem; text-wrap:balance }
  a { display:inline-flex; align-items:center; min-height:44px; padding:0 20px;
    border-radius:8px; background:#82d5aa; color:#0b0d0c; font-weight:600; text-decoration:none }
  a:focus-visible { outline:2px solid #82d5aa; outline-offset:4px }
</style>
</head>
<body>
<main>
  <h1>共有ページを開けませんでした</h1>
  <p>通信環境を確認してから、もう一度お試しください。</p>
  <a href="">もう一度読み込む</a>
</main>
</body>
</html>`
