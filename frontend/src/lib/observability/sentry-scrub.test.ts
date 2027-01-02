import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { SENTRY_SAFE_OPTIONS, isSentryConfigured, sentryIngestOrigin } from "./sentry-config.ts"
import { redactText, scrubBreadcrumb, scrubEvent, scrubUrl } from "./sentry-scrub.ts"

const DSN = "https://abc123publickey@o4501.ingest.us.sentry.io/4502"

describe("sentry config", () => {
  it("is off when the DSN is empty, unset or malformed", () => {
    for (const value of [undefined, null, "", "   ", "not a url", "http://k@o1.ingest.sentry.io/1", "https://o1.ingest.sentry.io/1", "https://k@o1.ingest.sentry.io/abc"]) {
      assert.equal(isSentryConfigured(value), false, String(value))
      assert.equal(sentryIngestOrigin(value), "", String(value))
    }
  })

  it("returns only the ingest origin for CSP (no key)", () => {
    assert.equal(sentryIngestOrigin(DSN), "https://o4501.ingest.us.sentry.io")
    assert.equal(sentryIngestOrigin(DSN).includes("abc123"), false)
  })

  it("keeps PII off and tracing at 0", () => {
    assert.equal(SENTRY_SAFE_OPTIONS.sendDefaultPii, false)
    assert.equal(SENTRY_SAFE_OPTIONS.tracesSampleRate, 0)
    assert.equal("replaysSessionSampleRate" in SENTRY_SAFE_OPTIONS, false)
  })
})

describe("sentry scrubber", () => {
  it("redacts emails, bearer tokens and JWTs", () => {
    const text = redactText("user taro@example.com failed with Bearer abc.def-123 and eyJhbGciOi.eyJzdWIiOi.c2ln")
    assert.equal(text.includes("taro@example.com"), false)
    assert.equal(text.includes("abc.def-123"), false)
    assert.equal(text.includes("eyJhbGciOi"), false)
    assert.match(text, /\[email\]/)
    assert.match(text, /Bearer \[redacted\]/)
  })

  it("truncates long text", () => {
    assert.ok(redactText("x".repeat(1000)).length <= 301)
  })

  it("drops query strings and hashes and replaces dynamic segments with route names", () => {
    assert.equal(scrubUrl("https://app.example.com/documents/9?token=secret#frag"), "https://app.example.com/documents/[id]")
    assert.equal(scrubUrl("/u/taro@example.com?x=1"), "/u/[username]")
    assert.equal(scrubUrl("/api/v1/search?q=sample&types=task"), "/api/v1/search")
    assert.equal(scrubUrl("/api/v1/journal_review?period=week&anchor=2024-01-01"), "/api/v1/journal_review")
    assert.equal(scrubUrl("/documents/new"), "/documents/new")
    assert.equal(scrubUrl("/documents/import"), "/documents/import")
    assert.equal(scrubUrl("/not-a-page/private"), "/[unlisted]")
  })

  it("removes user, cookies, headers, body and query from the event", () => {
    const event = scrubEvent({
      user: { id: "u1", email: "taro@example.com", ip_address: "203.0.113.9" },
      request: {
        url: "https://app.example.com/documents/9?q=private",
        method: "POST",
        headers: { Authorization: "Bearer secret", Cookie: "sb=1" },
        cookies: { sb: "1" },
        data: "{\"body\":\"my private note\"}",
        query_string: "q=private",
      },
      extra: { body: "my private note" },
      contexts: { browser: { name: "Chrome" }, state: { form: "text" } },
      tags: { note: "mail taro@example.com" },
      message: "failed for taro@example.com",
    })
    assert.equal("user" in event, false)
    assert.equal("extra" in event, false)
    assert.deepEqual(event.request, { url: "https://app.example.com/documents/[id]", method: "POST" })
    assert.deepEqual(Object.keys(event.contexts as object), ["browser"])
    assert.equal((event.tags as { note: string }).note, "mail [email]")
    assert.equal(event.message, "failed for [email]")
    assert.equal(JSON.stringify(event).includes("private"), false)
    assert.equal(JSON.stringify(event).includes("secret"), false)
  })

  it("redacts exception values and drops source context from frames", () => {
    const event = scrubEvent({
      exception: {
        values: [{
          type: "TypeError",
          value: "Cannot read note of taro@example.com",
          stacktrace: { frames: [{ filename: "https://app.example.com/_next/a.js?v=1", context_line: "const body = 'secret note'", vars: { body: "secret note" }, pre_context: ["x"], post_context: ["y"] }] },
        }],
      },
    })
    const value = (event.exception as { values: Array<Record<string, unknown>> }).values[0]
    assert.equal(value.value, "Cannot read note of [email]")
    const frame = (value.stacktrace as { frames: Array<Record<string, unknown>> }).frames[0]
    assert.equal(frame.filename, "https://app.example.com/_next/a.js")
    assert.equal("context_line" in frame || "vars" in frame || "pre_context" in frame || "post_context" in frame, false)
  })

  it("drops text-carrying breadcrumbs and keeps only paths for fetch and navigation", () => {
    assert.equal(scrubBreadcrumb({ category: "ui.input", message: "typed secret" }), null)
    assert.equal(scrubBreadcrumb({ category: "ui.click", message: "button 削除" }), null)
    assert.equal(scrubBreadcrumb({ category: "console", message: "token=abc" }), null)
    assert.equal(scrubBreadcrumb({ category: "custom", message: "free text" }), null)
    assert.deepEqual(
      scrubBreadcrumb({ category: "fetch", data: { method: "GET", url: "https://api.example.com/api/v1/documents?q=secret", status_code: 500, request_body: "x" } })?.data,
      { method: "GET", url: "https://api.example.com/api/v1/documents", status_code: 500 },
    )
    assert.deepEqual(
      scrubBreadcrumb({ category: "navigation", data: { from: "/login?next=/x", to: "/documents/9#h" } })?.data,
      { from: "/login", to: "/documents/[id]" },
    )
  })

  it("filters breadcrumbs inside the event too", () => {
    const event = scrubEvent({ breadcrumbs: [{ category: "console", message: "x" }, { category: "navigation", data: { to: "/a?b=c" } }] })
    assert.deepEqual(event.breadcrumbs, [{ category: "navigation", message: undefined, data: { from: undefined, to: "/[unlisted]" } }])
  })

  it("removes a real invite token from the whole event before send", () => {
    // workers-api の Project / Channel 招待と同じ 24 文字 Base58（0 / O / I / l を含まない）。
    const token = "Ab3xQ9".repeat(4)
    assert.equal(token.length, 24)
    assert.match(token, /^[1-9A-HJ-NP-Za-km-z]{24}$/)
    const publicId = "550e8400-e29b-41d4-a716-446655440000"
    const event = scrubEvent({
      message: `open failed ${token}`,
      transaction: `https://app.example.com/project-invites/${token}`,
      request: {
        url: `https://app.example.com/project-invites/${token}?next=/dashboard`,
        method: "GET",
        headers: { Referer: `https://app.example.com/project-invites/${token}` },
      },
      exception: {
        values: [{
          type: "Error",
          value: `Couldn't find invite ${token}`,
          stacktrace: {
            frames: [
              { filename: `https://app.example.com/project-invites/${token}`, abs_path: `https://app.example.com/project-invites/${token}` },
              { filename: "https://app.example.com/_next/static/chunks/a.js?v=1", abs_path: "https://app.example.com/_next/static/chunks/a.js" },
            ],
          },
        }],
      },
      breadcrumbs: [
        { category: "navigation", data: { from: `/project-invites/${token}`, to: "/dashboard" } },
        { category: "navigation", data: { from: `https://app.example.com/channel-invites/${token}`, to: "/inbox" } },
        { category: "fetch", data: { method: "GET", url: `https://app.example.com/api/v1/project-invites/${token}/join`, status_code: 404 } },
        { category: "xhr", data: { method: "GET", url: `/api/v1/channel-invites/${token}`, status_code: 404 } },
        { category: "fetch", data: { method: "GET", url: `https://app.example.com/invite/${publicId}`, status_code: 200 } },
        { category: "fetch", data: { method: "GET", url: `https://app.example.com/api/v1/people/invites/${publicId}`, status_code: 200 } },
        { category: "console", message: token },
      ],
    })
    const serialized = JSON.stringify(event)
    assert.equal(serialized.includes(token), false)
    assert.equal(serialized.includes(publicId), false)
    assert.equal(event.request?.url, "https://app.example.com/project-invites/[token]")
    assert.equal(event.transaction, "https://app.example.com/project-invites/[token]")
    assert.match(serialized, /\/project-invites\/\[token\]/)
    assert.match(serialized, /\/channel-invites\/\[token\]/)
    assert.match(serialized, /\/api\/v1\/project-invites\/\[token\]\/join/)
    assert.match(serialized, /\/api\/v1\/channel-invites\/\[token\]/)
    assert.match(serialized, /\/invite\/\[publicId\]/)
    assert.match(serialized, /\/api\/v1\/people\/invites\/\[publicId\]/)
    assert.match(serialized, /\/\[frame\]/)
    assert.match(serialized, /\/_next\/static\/chunks\/a\.js/)
  })

  it("drops channel slugs and storage object paths from the whole event", () => {
    const slug = "review-client"
    const userId = "11111111-2222-4333-8444-555555555555"
    const storagePath = `/storage/v1/object/avatars/${userId}/synthetic.webp`
    const event = scrubEvent({
      request: { url: `https://app.example.com/api/v1/channels/${slug}`, method: "GET" },
      exception: {
        values: [{
          type: "Error",
          value: "upload failed",
          stacktrace: {
            frames: [
              { filename: `https://project.supabase.co${storagePath}`, abs_path: `https://project.supabase.co${storagePath}` },
              { filename: "https://app.example.com/_next/static/chunks/a.js", abs_path: "https://app.example.com/_next/static/chunks/a.js" },
            ],
          },
        }],
      },
      breadcrumbs: [
        { category: "fetch", data: { method: "GET", url: `https://app.example.com/api/v1/channels/${slug}`, status_code: 500 } },
        { category: "fetch", data: { method: "POST", url: `https://project.supabase.co${storagePath}`, status_code: 200 } },
        { category: "xhr", data: { method: "GET", url: `https://project.supabase.co/storage/v1/object/public/document-images/${userId}/obsidian/abc.webp`, status_code: 200 } },
        { category: "fetch", data: { method: "GET", url: `https://app.example.com/api/v1/not-a-route/${slug}`, status_code: 404 } },
      ],
    })
    const serialized = JSON.stringify(event)
    assert.equal(serialized.includes(slug), false)
    assert.equal(serialized.includes(userId), false)
    assert.equal(serialized.includes("synthetic.webp"), false)
    assert.equal(event.request?.url, "https://app.example.com/api/v1/channels/[slug]")
    assert.match(serialized, /\/storage\/\[object\]/)
    assert.match(serialized, /\/\[unlisted\]/)
    assert.match(serialized, /\/\[frame\]/)
    assert.match(serialized, /\/_next\/static\/chunks\/a\.js/)
    assert.equal(scrubUrl("/api/v1/channels/reorder"), "/api/v1/channels/reorder")
    assert.equal(scrubUrl(`/api/v1/channels/${slug}/focus_logs`), "/api/v1/channels/[slug]/focus_logs")
    assert.equal(scrubUrl(`/api/v1/channels/${slug}/focus_logs/12`), "/api/v1/channels/[slug]/focus_logs/[id]")
    assert.equal(scrubUrl("/api/v1/documents"), "/api/v1/documents")
  })
})

it("removes opaque Bot credentials and consent query data before Sentry delivery", () => {
  const opaque = "2451d85e-4d4b-44ee-a244-e8c85a2947bf:ab_cd_ef_gh_ij_kl_mn_op_qr:st_uv_wx_yz_ab_cd_ef_gh_ij"
  const result = scrubEvent({
    request: { url: "https://app.example/oauth/bot/consent?request=PRIVATE_REQUEST&code=PRIVATE_CODE#PRIVATE_HASH", headers: { authorization: `Bearer ${opaque}` }, data: "PRIVATE_BODY" },
    message: `Bot exchange failed ${opaque}`,
    exception: { values: [{ value: `Code exchange ${opaque}` }] },
    user: { email: "private@example.invalid" },
    breadcrumbs: [{ category: "fetch", data: { url: "https://api.example/oauth/bot/token?refresh_token=PRIVATE_REFRESH", body: "PRIVATE_BODY" } }],
  })
  const serialized = JSON.stringify(result)
  assert.equal(serialized.includes(opaque), false)
  assert.doesNotMatch(serialized, /ab_cd_ef|st_uv_wx|PRIVATE_|private@example/)
})

describe("bot inbox review", () => {
  it("keeps neither the request ID nor the redo note", () => {
    const id = "11111111-1111-4111-8111-111111111111"
    assert.equal(scrubUrl(`https://api.example/api/v1/bot/requests/${id}/review`), "https://api.example/api/v1/bot/requests/[id]/[action]")
    assert.equal(scrubUrl("https://api.example/api/v1/bot/inbox?x=1"), "https://api.example/api/v1/bot/inbox")
    const event = scrubEvent({
      request: { url: `https://api.example/api/v1/bot/requests/${id}/review`, method: "POST", data: JSON.stringify({ decision: "redo", note: "PRIVATE_NOTE" }) },
      breadcrumbs: [{ category: "fetch", data: { method: "POST", url: `https://api.example/api/v1/bot/requests/${id}/review`, body: "PRIVATE_NOTE" } }],
      extra: { note: "PRIVATE_NOTE" },
    })
    const serialized = JSON.stringify(event)
    assert.doesNotMatch(serialized, /PRIVATE_NOTE/)
    assert.equal(serialized.includes(id), false)
  })
})

it("hides calendar sharing tokens, list ids and member ids", () => {
  const token = "Ab3C".repeat(6)
  assert.equal(scrubUrl(`/calendar-list-invites/${token}`), "/calendar-list-invites/[token]")
  assert.equal(scrubUrl(`/api/v1/calendar-list-invites/${token}/join`), "/api/v1/calendar-list-invites/[token]/join")
  assert.equal(scrubUrl("/api/v1/calendar/lists/7/members/8"), "/api/v1/calendar/lists/[id]/members/[userId]")
  assert.ok(!redactText(`Failed /calendar-list-invites/${token}`).includes(token))
})

it("scrubs calendar memo targets and query parameters", () => {
  for (const kind of ["events", "lists"]) {
    assert.equal(scrubUrl(`/api/v1/calendar/${kind}/678/memos?q=private`), `/api/v1/calendar/${kind}/[id]/memos`)
  }
})

it("removes event paths, settings ids, and login return targets", () => {
  const slug = "ExampleEventToken1234567"
  assert.equal(scrubUrl(`/e/${slug}`), "/e/[slug]")
  assert.equal(scrubUrl(`/api/v1/events/${slug}`), "/api/v1/events/[slug]")
  assert.equal(scrubUrl(`/api/v1/events/${slug}/registrations`), "/api/v1/events/[slug]/registrations")
  assert.equal(scrubUrl("/api/v1/calendar/events/12/registration"), "/api/v1/calendar/events/[id]/registration")
  assert.ok(!redactText(`/login?next=%2Fe%2F${slug}`).includes(slug))
})


it("share payload never survives URL, event or breadcrumb scrubbing", () => {
  const url = "/share?title=fixture-title&text=fixture-note&url=https%3A%2F%2Fexample.com#fragment"
  assert.equal(scrubUrl(url), "/share")
  const event = scrubEvent({ request: { url, data: "fixture-note" }, transaction: url, extra: { text: "fixture-note" }, breadcrumbs: [
    { category: "navigation", data: { from: url, to: "/login?next=" + encodeURIComponent(url) } },
    { category: "fetch", data: { url, body: "fixture-note" } },
    { category: "ui.input", message: "fixture-note" },
  ] })
  assert.doesNotMatch(JSON.stringify(event), /fixture-title|fixture-note|example\.com|fragment|next=/)
})
