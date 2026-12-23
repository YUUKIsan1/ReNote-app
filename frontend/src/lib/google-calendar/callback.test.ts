import assert from "node:assert/strict"
import test from "node:test"
import { handleGoogleCalendarCallback } from "./callback.ts"

const callback = "https://app.example/calendar/google/callback"
const valid = "?code=private%2Bcode&state=private-state&next=https://other.example"
const request = (query = valid) => new Request(callback + query)

test("認可コードを1回だけ送信し、接続済みを確認して機密情報のないURLへ戻る", async () => {
  let calls = 0
  const response = await handleGoogleCalendarCallback(request(), async (path, init) => {
    calls++
    assert.equal(path, "/api/v1/integrations/google_calendar/oauth/callback")
    assert.equal(init.method, "POST")
    assert.equal(init.cache, "no-store")
    assert.equal(init.redirect, "error")
    assert.deepEqual(JSON.parse(String(init.body)), {
      google_calendar_oauth: { code: "private+code", state: "private-state" },
    })
    return { google_calendar_connection: { connected: true } }
  })
  assert.equal(calls, 1)
  assert.equal(response.status, 303)
  assert.equal(response.headers.get("location"), "/settings/calendar#google-calendar")
  assert.equal(response.headers.get("referrer-policy"), "no-referrer")
  assert.equal(response.headers.get("cache-control"), "no-store")
})

test("キャンセル、欠落、重複、HEADではコード交換を行わない", async () => {
  let calls = 0
  const send = async () => { calls++; return {} }
  for (const query of ["?error=access_denied&state=private-state", "?code=a", "?state=b", "?code=%20&state=b", valid + "&code=other", valid + "&state=other", valid + "&error=other"]) {
    const response = await handleGoogleCalendarCallback(request(query), send)
    const reason = query.includes("access_denied") ? "cancelled" : "invalid"
    assert.equal(response.headers.get("location"), `/settings/calendar?google_calendar=${reason}#google-calendar`)
  }
  await handleGoogleCalendarCallback(new Request(callback + valid, { method: "HEAD" }), send)
  assert.equal(calls, 0)
})

test("失敗や未接続を成功として扱わず、再送も外部エラーの転送もしない", async () => {
  for (const result of [{}, { google_calendar_connection: { connected: false } }, new Error("private-code")]) {
    let calls = 0
    const response = await handleGoogleCalendarCallback(request(), async () => {
      calls++
      if (result instanceof Error) throw result
      return result
    })
    assert.equal(calls, 1)
    assert.equal(response.headers.get("location"), "/settings/calendar?google_calendar=failed#google-calendar")
  }
})

test("ログイン切れと認証の不一致は固定の案内だけを返す", async () => {
  for (const [status, reason] of [[401, "session"], [422, "invalid"], [502, "failed"]] as const) {
    const response = await handleGoogleCalendarCallback(request(), async () => {
      throw Object.assign(new Error("private provider message"), { status })
    })
    assert.equal(response.headers.get("location"), `/settings/calendar?google_calendar=${reason}#google-calendar`)
  }
})
