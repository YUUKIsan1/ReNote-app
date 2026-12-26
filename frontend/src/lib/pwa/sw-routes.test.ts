import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { describe, it } from "node:test"
import {
  CACHE_LIMITS,
  classifySwRequest,
  isCachingRoute,
  NAVIGATION_HARD_TIMEOUT_MS,
  NAVIGATION_TIMEOUT_SECONDS,
  NavigationTimeoutError,
  withHardTimeout,
} from "./sw-routes.ts"

const ORIGIN = "https://renote.example"
const req = (path: string, destination = "", rsc = false, origin = ORIGIN) => ({ url: `${origin}${path}`, destination, rsc })
const route = (r: ReturnType<typeof req>) => classifySwRequest(r, ORIGIN)

describe("sw routes never cache API / auth / Supabase", () => {
  it("keeps auth, oauth, api, serwist, ads.txt and the manifest network-only", () => {
    for (const path of ["/oauth/bot/consent?request=fixture", "/settings/bots", "/api/v1/bot/connections", "/api/v1/memos", "/auth/callback", "/calendar/google/callback?code=fixture&state=fixture", "/oauth/google", "/serwist/sw.js", "/ads.txt", "/manifest.webmanifest"]) {
      assert.equal(route(req(path, "document")), "network-only", path)
      assert.equal(route(req(path, "")), "network-only", path)
    }
  })

  it("never routes cross-origin requests (Workers API, Supabase, AdSense)", () => {
    for (const origin of ["https://api.renote.example", "https://abc.supabase.co", "https://pagead2.googlesyndication.com"]) {
      const r = route(req("/rest/v1/memos", "", false, origin))
      assert.equal(r, "passthrough", origin)
      assert.equal(isCachingRoute(r), false)
    }
  })

  it("does not cache private pages; they get a timeout and the offline page", () => {
    for (const path of ["/dashboard", "/tasks/123", "/documents/9", "/p/slug", "/memos/5"]) {
      const r = route(req(path, "document"))
      assert.equal(r, "private-nav", path)
      assert.equal(isCachingRoute(r), false)
    }
    assert.equal(route(req("/tasks/123", "", true)), "passthrough")
  })

  it("caches only the memos shell, hashed static files and same-origin images/fonts", () => {
    assert.equal(route(req("/memos", "document")), "shell-nav")
    assert.equal(route(req("/memos", "", true)), "shell-nav")
    assert.equal(route(req("/_next/static/chunks/app.js", "script")), "next-static")
    assert.equal(route(req("/brand/renote-icon.png", "image")), "static-asset")
    assert.equal(route(req("/_next/image?url=x", "image")), "passthrough")
  })

  it("uses a 3 second navigation timeout and bounded caches", () => {
    assert.equal(NAVIGATION_TIMEOUT_SECONDS, 3)
    for (const limit of Object.values(CACHE_LIMITS)) {
      assert.ok(limit.maxEntries > 0 && limit.maxAgeSeconds > 0)
    }
  })

  it("sw.ts cleans outdated precaches and uses these routes", () => {
    const sw = readFileSync(new URL("../../app/sw.ts", import.meta.url), "utf8")
    assert.match(sw, /cleanupOutdatedCaches: true/)
    assert.match(sw, /classifySwRequest/)
    assert.match(sw, /networkTimeoutSeconds: NAVIGATION_TIMEOUT_SECONDS/)
    assert.match(sw, /RENOTE_CLEAR_RUNTIME_CACHES/)
  })
})

describe("shell navigation hard timeout", () => {
  it("rejects a navigation that never answers once the hard limit passes", async () => {
    const never = new Promise<Response>(() => {})
    await assert.rejects(withHardTimeout(never, 20), NavigationTimeoutError)
  })

  it("returns the cached or network response when it arrives in time", async () => {
    const value = await withHardTimeout(Promise.resolve("cached"), 50)
    assert.equal(value, "cached")
  })

  it("keeps the hard limit just after the cache lookup time", () => {
    assert.ok(NAVIGATION_HARD_TIMEOUT_MS > NAVIGATION_TIMEOUT_SECONDS * 1000)
    assert.ok(NAVIGATION_HARD_TIMEOUT_MS <= NAVIGATION_TIMEOUT_SECONDS * 1000 + 1000)
  })

  it("applies the hard limit only to document navigations of the memos shell", () => {
    const sw = readFileSync(new URL("../../app/sw.ts", import.meta.url), "utf8")
    assert.match(sw, /class ShellNavigationFirst extends NetworkFirst/)
    assert.match(sw, /if \(request\.destination !== "document"\) return pending/)
    assert.match(sw, /handler: new ShellNavigationFirst\(/)
  })
})


it("only the exact share shell is cached and legacy navigation preload is disabled", () => {
  for (const path of ["/share?text=fixture", "/share/?url=https%3A%2F%2Fexample.com"]) {
    assert.equal(route(req(path, "document")), "shell-nav")
    assert.equal(route(req(path, "", true)), "shell-nav")
  }
  assert.equal(route(req("/share/child?text=fixture", "document")), "private-nav")
  const sw = readFileSync(new URL("../../app/sw.ts", import.meta.url), "utf8")
  assert.match(sw, /navigationPreload: false/)
  assert.match(sw, /registration\.navigationPreload\?\.disable\(\)/)
})
