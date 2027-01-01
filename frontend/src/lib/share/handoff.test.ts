import test from "node:test"
import assert from "node:assert/strict"
import { receiveShare } from "./handoff.ts"

const post = (body: BodyInit, headers: Record<string, string> = {}) =>
  receiveShare(new Request("https://app.example/share/receive", {method:"POST", body, headers}))

test("the network fallback returns only a non-cacheable, nonce-bound handoff", async () => {
  const fields = new URLSearchParams({title:"Example", text:"<b>text</b>", url:"https://example.com/", ignored:"not-forwarded"})
  const response = await post(fields, {"Sec-Fetch-Site":"none", Origin:"null"})
  assert.equal(response.status, 200)
  assert.match(response.headers.get("Cache-Control")!, /private, no-store/)
  assert.equal(response.headers.get("Referrer-Policy"), "no-referrer")
  assert.equal(response.headers.get("Location"), null)
  const html = await response.text()
  const nonce = html.match(/<script nonce="([a-f0-9]+)">/)?.[1]
  assert.ok(nonce && response.headers.get("Content-Security-Policy")?.includes("nonce-" + nonce))
  assert.doesNotMatch(html, /<b>|not-forwarded|\/share\?/)
  assert.match(html, /location.replace\("\/share"\)/)
})

test("rejects unrelated sites, unsupported bodies and oversized input", async () => {
  assert.equal((await post(new URLSearchParams(), {Origin:"https://other.example"})).status, 403)
  assert.equal((await post("plain")).status, 415)
  assert.equal((await post(new URLSearchParams({text:"a".repeat(170000)}))).status, 413)
})

test("a same-origin navigation keeps the browser host when Next normalizes loopback", async () => {
  const fallback = (origin: string) => receiveShare(new Request("http://localhost:4321/share/receive", {
    method:"POST", body:new URLSearchParams({text:"example"}),
    headers:{Origin:origin, Host:"127.0.0.1:4321", "Sec-Fetch-Site":"same-origin"},
  }))
  assert.equal((await fallback("http://127.0.0.1:4321")).status, 200)
  assert.equal((await fallback("http://other.example")).status, 403)
})

test("rejected shares offer a fixed recovery link without echoing or forwarding input", async () => {
  const body = new URLSearchParams({text:"private-example"})
  for (const [status, response] of [
    [403, await post(body, { Origin: "https://other.example" })],
    [415, await post("private-example")],
    [413, await post(new URLSearchParams({text:"private-example" + "文".repeat(18300)}))],
  ] as const) {
    assert.equal(response.status, status)
    assert.equal(response.headers.get("Location"), null)
    assert.equal(response.headers.get("Referrer-Policy"), "no-referrer")
    assert.match(response.headers.get("Content-Type")!, /text\/html/)
    assert.match(response.headers.get("Content-Security-Policy")!, /default-src 'none'/)
    const html = await response.text()
    assert.match(html, /<a href="\/share">/)
    assert.doesNotMatch(html, /private-example|other\.example|文文文|<script|<form/)
  }
})
