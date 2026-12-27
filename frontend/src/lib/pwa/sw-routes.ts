/**
 * （親 ）: Service Worker のルーティング判定（DOM / SW API に依存しない部分）。
 * sw.ts はこの判定だけを使う。テストで「API・認証・外部オリジンはキャッシュしない」を確かめる。
 */

export const DAY_SECONDS = 24 * 60 * 60

/** 認証・API・SW 自体など、同一オリジンでも絶対にキャッシュしないパス。 */
export const NETWORK_ONLY_PATH = /^\/(auth|oauth|api|serwist)\/|^\/(?:ads\.txt|manifest\.webmanifest)$|^\/calendar\/google\/callback\/?$|^\/settings\/bots(?:\/|$)/

/** 本文を含まない画面枠だけのページ（/ の allowlist）。 */
export const OFFLINE_SHELL_PATH = /^\/(?:memos|share)\/?$/

/**
 * ページを開くときにネットワークを待つ上限（秒）。これを過ぎたら `/~offline` を出す。
 * 完了条件「機内モード・電波が弱いときも 3 秒以内に外枠かオフライン表示」に合わせる。
 */
export const NAVIGATION_TIMEOUT_SECONDS = 3

export const CACHE_LIMITS = {
  nav: { maxEntries: 50, maxAgeSeconds: 30 * DAY_SECONDS },
  nextStatic: { maxEntries: 200, maxAgeSeconds: 30 * DAY_SECONDS },
  staticImages: { maxEntries: 64, maxAgeSeconds: 30 * DAY_SECONDS },
} as const

export type SwRoute =
  /** 画面枠だけのページ: NetworkFirst（タイムアウト付き）→ キャッシュ */
  | "shell-nav"
  /** 認証・API など: NetworkOnly（キャッシュしない） */
  | "network-only"
  /** それ以外のページ（ログインした人の HTML/RSC を含む）: NetworkOnly + タイムアウト → /~offline */
  | "private-nav"
  /** ハッシュ付き JS/CSS: CacheFirst */
  | "next-static"
  /** 同一オリジンの画像・フォント: StaleWhileRevalidate */
  | "static-asset"
  /** どのルートにも当てない（外部オリジン: Workers API・Supabase・AdSense など） */
  | "passthrough"

export type SwRequestLike = {
  url: string
  destination: string
  rsc: boolean
}

export function classifySwRequest(request: SwRequestLike, origin: string): SwRoute {
  const url = new URL(request.url)
  if (url.origin !== origin) return "passthrough"
  const isNavigation = request.destination === "document" || request.rsc
  if (NETWORK_ONLY_PATH.test(url.pathname)) return "network-only"
  if (isNavigation && OFFLINE_SHELL_PATH.test(url.pathname)) return "shell-nav"
  if (request.destination === "document") return "private-nav"
  if (url.pathname.startsWith("/_next/static/")) return "next-static"
  if (!url.pathname.startsWith("/_next/") && (request.destination === "image" || request.destination === "font")) {
    return "static-asset"
  }
  return "passthrough"
}

/** キャッシュに書き込む可能性があるルート。 */
export function isCachingRoute(route: SwRoute): boolean {
  return route === "shell-nav" || route === "next-static" || route === "static-asset"
}

/**
 * review: NetworkFirst の networkTimeoutSeconds は「キャッシュを探し始める時刻」で、
 * キャッシュがないと元の通信を待ち続ける。ページ（document）を開くときは、
 * この上限を過ぎたら必ず失敗にして、fallbacks の /~offline へ進ませる。
 * キャッシュを探す時間の分だけ少し余裕を持たせる。
 */
export const NAVIGATION_HARD_TIMEOUT_MS = NAVIGATION_TIMEOUT_SECONDS * 1000 + 500

export class NavigationTimeoutError extends Error {
  constructor() {
    super("navigation timed out")
    this.name = "NavigationTimeoutError"
  }
}

/** promise が ms 以内に終わらなければ NavigationTimeoutError で失敗させる。 */
export function withHardTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new NavigationTimeoutError()), ms)
  })
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer))
}
