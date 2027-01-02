/// <reference lib="webworker" />
import {
  CacheFirst,
  ExpirationPlugin,
  NetworkFirst,
  NetworkOnly,
  Serwist,
  StaleWhileRevalidate,
} from "serwist"
import type {
  PrecacheEntry,
  RuntimeCaching,
  SerwistGlobalConfig,
  StrategyHandler,
} from "serwist"
import { reviewNavigation } from "../lib/pwa/review-navigation"
import { receiveShare } from "../lib/share/handoff"
import { handleShareShell } from "../lib/pwa/share-shell"
import {
  CACHE_LIMITS,
  classifySwRequest,
  NAVIGATION_HARD_TIMEOUT_MS,
  NAVIGATION_TIMEOUT_SECONDS,
  type SwRoute,
  withHardTimeout,
} from "../lib/pwa/sw-routes"

declare global {
  interface WorkerGlobalScope extends SerwistGlobalConfig {
    __SW_MANIFEST: (PrecacheEntry | string)[] | undefined
  }
}

declare const self: ServiceWorkerGlobalScope

// ルーティングの判定は lib/pwa/sw-routes.ts にまとめ、テストで
// 「API・認証・Supabase・外部オリジンはキャッシュしない」を確かめている。
function routeOf(request: Request, url: URL): SwRoute {
  return classifySwRequest(
    { url: url.href, destination: request.destination, rsc: request.headers.get("RSC") === "1" },
    self.location.origin,
  )
}

// review: キャッシュがない /memos でも、ページ（document）を開くときは上限で打ち切る。
// 上限を過ぎたら失敗にして、Strategy の handlerDidError（fallbacks）で /~offline を出す。
// RSC は HTML の fallback を返さない境界を守るため、従来どおり打ち切らない。
class ShellNavigationFirst extends NetworkFirst {
  async _handle(request: Request, handler: StrategyHandler): Promise<Response> {
    const pending = super._handle(request, handler)
    if (request.destination !== "document") return pending
    return withHardTimeout(pending, NAVIGATION_HARD_TIMEOUT_MS)
  }
}

function isReviewUrl(url: URL) {
  return url.origin === self.location.origin && url.pathname.startsWith("/s/")
}

const runtimeCaching: RuntimeCaching[] = [
  {
    method: "POST",
    matcher: ({ url }) => url.origin === self.location.origin && url.pathname === "/share/receive",
    handler: ({ request }) => receiveShare(request),
  },
  {
    matcher: ({ request, url }) => request.destination === "document" && isReviewUrl(url),
    handler: reviewNavigation,
  },
  {
    matcher: ({ request, url }) => routeOf(request, url) === "shell-nav" && /^\/share\/?$/.test(url.pathname),
    handler: async ({ request }) => {
      const cache = await caches.open("renote-share-shell-v1")
      try {
        return await handleShareShell(request, {
          fetch: clean => fetch(clean),
          match: key => cache.match(key),
          put: (key, response) => cache.put(key, response),
        })
      } catch (error) {
        if (request.destination !== "document") throw error
        const offline = await serwist.matchPrecache("/~offline")
        if (offline) return offline
        throw error
      }
    },
  },
  {
    // 画面枠だけのページ（/memos）: ネットワーク優先、オフラインならキャッシュから開き直せる。
    // 本文はクライアントで API から読むので、URL キーのキャッシュに他人の内容は入らない。
    matcher: ({ request, url }) => routeOf(request, url) === "shell-nav",
    handler: new ShellNavigationFirst({
      cacheName: "renote-nav",
      networkTimeoutSeconds: NAVIGATION_TIMEOUT_SECONDS,
      plugins: [
        new ExpirationPlugin(CACHE_LIMITS.nav),
        {
          // Documents and RSC payloads share a URL; key them apart so one
          // response type cannot poison the other's cache entry.
          cacheKeyWillBeUsed: async ({ request }: { request: Request }) =>
            request.headers.get("RSC") === "1"
              ? `${request.url}${request.url.includes("?") ? "&" : "?"}__rsc=1`
              : request.url,
        },
      ],
    }),
  },
  {
    matcher: ({ request, url }) => routeOf(request, url) === "network-only",
    handler: new NetworkOnly(),
  },
  {
    // ログインした人のページ（HTML）はキャッシュしない。ネットワークを待つのは
    // NAVIGATION_TIMEOUT_SECONDS まで。間に合わなければ失敗扱いにして、
    // fallbacks の /~offline を出す（真っ白な画面で待たせない）。
    matcher: ({ request, url }) => routeOf(request, url) === "private-nav",
    handler: new NetworkOnly({ networkTimeoutSeconds: NAVIGATION_TIMEOUT_SECONDS }),
  },
  {
    matcher: ({ request, url }) => routeOf(request, url) === "next-static",
    handler: new CacheFirst({
      cacheName: "renote-next-static",
      plugins: [new ExpirationPlugin(CACHE_LIMITS.nextStatic)],
    }),
  },
  {
    matcher: ({ request, url }) => routeOf(request, url) === "static-asset",
    handler: new StaleWhileRevalidate({
      cacheName: "renote-static-images",
      plugins: [new ExpirationPlugin(CACHE_LIMITS.staticImages)],
    }),
  },
]

const serwist = new Serwist({
  precacheEntries: self.__SW_MANIFEST,
  // ビルドごとに古くなった precache を、新しい SW の activate 時に消す。
  precacheOptions: { cleanupOutdatedCaches: true },
  skipWaiting: false,
  clientsClaim: true,
  // Preload bypasses the clean /share request and could fetch the original query.
  navigationPreload: false,
  runtimeCaching,
  fallbacks: {
    entries: [
      {
        url: "/~offline",
        matcher: ({ request }) => request.destination === "document" && !isReviewUrl(new URL(request.url)),
      },
    ],
  },
})

serwist.addEventListeners()

// Serwist does not disable a previous registration's enabled preload when false.
self.addEventListener("activate", (event) => {
  event.waitUntil(self.registration.navigationPreload?.disable() ?? Promise.resolve())
})

function safeInternalUrl(raw: unknown): string {
  if (typeof raw !== "string") return "/"
  try {
    const url = new URL(raw, self.location.origin)
    return url.origin === self.location.origin
      ? `${url.pathname}${url.search}${url.hash}`
      : "/"
  } catch {
    return "/"
  }
}

self.addEventListener("push", (event) => {
  let data: { title?: string; body?: string; url?: string } = {}
  try {
    data = event.data ? (event.data.json() as typeof data) : {}
  } catch {
    data = { body: event.data ? event.data.text() : "" }
  }

  const title = data.title || "ReNote"
  event.waitUntil(
    self.registration.showNotification(title, {
      body: data.body || "",
      icon: "/brand/renote-icon.png",
      data: { url: safeInternalUrl(data.url) },
    }),
  )
})

self.addEventListener("notificationclick", (event) => {
  event.notification.close()
  const url = safeInternalUrl(event.notification.data?.url)

  event.waitUntil(
    self.clients
      .matchAll({ type: "window", includeUncontrolled: true })
      .then((list) => {
        for (const client of list) {
          if ("focus" in client) {
            void client.navigate(url)
            return client.focus()
          }
        }
        return self.clients.openWindow(url)
      }),
  )
})

// Background Sync (Chromium): the SW holds no auth token, so it just nudges
// open pages to drain their IndexedDB outbox; offline tabs flush on their own
// online/visibilitychange signals instead.
self.addEventListener("sync", (event) => {
  if ((event as { tag: string }).tag !== "renote-outbox") return
  event.waitUntil(
    self.clients
      .matchAll({ type: "window", includeUncontrolled: true })
      .then((clients) => {
        for (const client of clients) {
          if (!isReviewUrl(new URL(client.url))) client.postMessage({ type: "RENOTE_OUTBOX_FLUSH" })
        }
      }),
  )
})

self.addEventListener("message", (event) => {
  if (event.data?.type === "RENOTE_WARM_SHARE_SHELL") {
    event.waitUntil((async () => {
      const cache = await caches.open("renote-share-shell-v1")
      await handleShareShell(new Request(new URL("/share", self.location.origin)), {
        fetch: clean => fetch(clean),
        match: key => cache.match(key),
        put: (key, response) => cache.put(key, response),
      })
    })().catch(() => {}))
    return
  }
  if (event.data?.type !== "RENOTE_CLEAR_RUNTIME_CACHES") return
  event.waitUntil(
    self.caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith("renote-"))
            .map((key) => self.caches.delete(key)),
        ),
      ),
  )
})
