import assert from "node:assert/strict"
import test from "node:test"
import { readFileSync } from "node:fs"
import {
  isPublicReaderPath,
  guestRegisterReturnPath,
} from "../auth/redirects.ts"
import { lockablePath } from "../auth/app-lock/policy.ts"
import { isShelllessPath } from "../app-shell-paths.ts"
import { canShowUpdatePrompt } from "../pwa/update-prompt-gate.ts"
import { classifySwRequest, isCachingRoute } from "../pwa/sw-routes.ts"
import { isPublicAdSurfacePath } from "../public-routes.ts"
import { resolveApiBaseUrl } from "../api/api-routing.ts"
import {
  redactText,
  scrubUrl,
  scrubEvent,
} from "../observability/sentry-scrub.ts"
import { canShareForReview } from "./review-blocks.ts"

test("review pages are public and shellless with no ads update notice or navigation cache", () => {
  const slug = "ExampleShareToken1234567",
    path = `/s/${slug}`
  assert.equal(isPublicReaderPath(path), true)
  assert.equal(guestRegisterReturnPath(path), path)
  assert.equal(isShelllessPath(path), true)
  assert.equal(lockablePath(path), false)
  assert.equal(canShowUpdatePrompt(path, "signed_in"), false)
  assert.equal(isPublicAdSurfacePath(path), false)
  assert.equal(
    classifySwRequest(
      {
        url: `https://app.example${path}`,
        destination: "document",
        rsc: false,
      },
      "https://app.example",
    ),
    "private-nav",
  )
  assert.equal(
    isCachingRoute(
      classifySwRequest(
        { url: `https://app.example${path}`, destination: "", rsc: true },
        "https://app.example",
      ),
    ),
    false,
  )
  for (const method of ["GET", "POST", "PATCH", "DELETE"])
    assert.equal(
      resolveApiBaseUrl(
        "/api/v1/documents/9/review_share",
        { method },
        { workersUrl: "https://api.example" },
      ),
      "https://api.example",
    )
  for (const method of ["PATCH", "DELETE"])
    assert.equal(
      resolveApiBaseUrl(
        "/api/v1/documents/9/review_comments/7",
        { method },
        { workersUrl: "https://api.example" },
      ),
      "https://api.example",
    )
  assert.equal(
    resolveApiBaseUrl(`/api/v1/public/shares/${slug}`, undefined, {
      workersUrl: "https://api.example",
    }),
    "https://api.example",
  )
  assert.equal(
    resolveApiBaseUrl(
      `/api/v1/public/shares/${slug}/comments`,
      { method: "POST" },
      { workersUrl: "https://api.example" },
    ),
    "https://api.example",
  )
})
test("review paths names and bodies are scrubbed before observability", () => {
  const slug = "0".repeat(24)
  for (const [path, template] of [
    [`/s/${slug}`, "/s/[slug]"],
    [`/api/v1/public/shares/${slug}`, "/api/v1/public/shares/[slug]"],
    [
      `/api/v1/public/shares/${slug}/comments`,
      "/api/v1/public/shares/[slug]/comments",
    ],
    ["/api/v1/documents/9/review_share", "/api/v1/documents/[id]/review_share"],
    [
      "/api/v1/documents/9/review_comments/3",
      "/api/v1/documents/[id]/review_comments/[id]",
    ],
  ])
    assert.equal(scrubUrl(path), template)
  assert.ok(
    !redactText(
      `request /s/${slug} /api/v1/public/shares/${slug}/comments %2fs%2f${slug}`,
    ).includes(slug),
  )
  const event = scrubEvent({
    request: {
      url: `/s/${slug}`,
      data: { author_name: "Private name", body: "Private feedback" },
    },
    extra: { author_name: "Private name", body: "Private feedback" },
  })
  assert.ok(!JSON.stringify(event).includes("Private"))
})
test("review sharing is unavailable for protected or sheet documents and server fetch forwards no credentials", () => {
  assert.equal(canShareForReview({ content_format: "page" }), true)
  assert.equal(
    canShareForReview({ protection_enabled: true, content_format: "page" }),
    false,
  )
  assert.equal(canShareForReview({ content_format: "sheet" }), false)
  const source = readFileSync(
    new URL("../api/public-review-share.ts", import.meta.url),
    "utf8",
  )
  assert.match(source, /credentials:\s*"omit"/)
  assert.match(source, /cache:\s*"no-store"/)
  assert.doesNotMatch(source, /from ["']next\/headers/)
})
