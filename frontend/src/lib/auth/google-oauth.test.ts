import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { googleOAuthAuthorizationUrl } from "./google-oauth.ts"

describe("googleOAuthAuthorizationUrl", () => {
  const supabaseUrl = "https://project.supabase.co"

  it("accepts an HTTPS authorization URL from the configured Supabase project", () => {
    assert.equal(
      googleOAuthAuthorizationUrl(
        "https://project.supabase.co/auth/v1/authorize?provider=google",
        supabaseUrl,
      ),
      "https://project.supabase.co/auth/v1/authorize?provider=google",
    )
  })

  it("rejects missing, malformed, insecure, and foreign authorization URLs", () => {
    for (const value of [
      null,
      "not-a-url",
      "http://project.supabase.co/auth/v1/authorize",
      "https://other.supabase.co/auth/v1/authorize",
    ]) {
      assert.throws(
        () => googleOAuthAuthorizationUrl(value, supabaseUrl),
        /Googleログインを開始できませんでした/,
      )
    }
  })
})
