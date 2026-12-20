import assert from "node:assert/strict"
import { test } from "node:test"
import { grokConnectPromptUrl } from "./grok-connect.ts"

test("Grok connection uses the fixed prompt link with only one encoded text parameter and no Bot id", () => {
  for (const host of ["production.example.invalid", "staging.example.invalid"]) {
    const link = grokConnectPromptUrl(`https://${host}/`)!
    const url = new URL(link)
    assert.equal(url.origin, "https://cursor.com")
    assert.equal(url.pathname, "/grok-bot/link/v1/prompt")
    assert.deepEqual([...url.searchParams.keys()], ["text"])
    const text = url.searchParams.get("text")!
    assert.ok(text.includes(`https://${host}/mcp`))
    assert.equal(text.match(/\/mcp/g)?.length, 1)
    assert.ok(text.length <= 1000)
    assert.doesNotMatch(text, /[\r\n\u2028\u2029]|読み取り専用|read.only|%[0-9A-F]{2}/i)
    assert.match(text, /同意画面で選/)
    assert.match(text, /指示するまで.*取得.*変更/)
    assert.ok(link.includes(encodeURIComponent(`https://${host}/mcp`)))
  }
  assert.equal(grokConnectPromptUrl("https://worker.example.invalid"), grokConnectPromptUrl("https://worker.example.invalid:443/"))
})

test("prompt text accepts 1000 characters and rejects 1001 instead of truncating the MCP URL", () => {
  const length = new URL(grokConnectPromptUrl("https://a.invalid")!).searchParams.get("text")!.length
  const origin = (extra: number) => `https://${"a".repeat(1 + extra)}.invalid`
  const atLimit = new URL(grokConnectPromptUrl(origin(1000 - length))!).searchParams.get("text")!
  assert.equal(atLimit.length, 1000)
  assert.equal(grokConnectPromptUrl(origin(1001 - length)), null)
})

test("unsafe or missing origin cannot expose a credential, path, query or fragment in a prompt", () => {
  for (const value of [undefined, "", "http://worker.example", "javascript:alert(1)",
    "https://user:PRIVATE_MARKER@worker.example", "https://worker.example/api",
    "https://worker.example?token=PRIVATE_MARKER", "https://worker.example#PRIVATE_MARKER",
    "https://worker.example/?", "https://worker.example/#", "https://work\ner.example",
    "https://worker.example/\\other", "https://worker.example:8443"])
    assert.equal(grokConnectPromptUrl(value), null)
})
