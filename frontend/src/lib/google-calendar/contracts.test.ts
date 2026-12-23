import assert from "node:assert/strict"
import { describe, it } from "node:test"
import {
  GOOGLE_CALENDAR_CONNECTION_PATH,
  GOOGLE_CALENDAR_EVENTS_PATH,
  GOOGLE_CALENDAR_OAUTH_CALLBACK_PATH,
  GOOGLE_CALENDAR_OAUTH_START_PATH,
  googleCalendarCallbackNotice,
  googleCalendarCalendarNotices,
  calendarUrlAfterNotice,
  googleCalendarConnectionRequest,
  googleCalendarDisconnectRequest,
  googleCalendarEventsRequest,
  googleCalendarOAuthCallbackRequest,
  googleCalendarOAuthStartRequest,
  googleCalendarPanelState,
} from "./contracts.ts"

describe("Google Calendar API contracts", () => {
  it("keeps the panel connection and OAuth start requests stable", () => {
    assert.deepEqual(googleCalendarConnectionRequest(), {
      path: GOOGLE_CALENDAR_CONNECTION_PATH,
      init: { cache: "no-store" },
    })
    assert.deepEqual(googleCalendarOAuthStartRequest(), {
      path: GOOGLE_CALENDAR_OAUTH_START_PATH,
      init: { method: "POST" },
    })
  })

  it("sends the callback code and state in the backend payload", () => {
    const request = googleCalendarOAuthCallbackRequest("oauth-code", "oauth-state")

    assert.equal(request.path, GOOGLE_CALENDAR_OAUTH_CALLBACK_PATH)
    assert.equal(request.init.method, "POST")
    assert.deepEqual(JSON.parse(String(request.init.body)), {
      google_calendar_oauth: { code: "oauth-code", state: "oauth-state" },
    })
  })

  it("keeps disconnect and event range requests stable", () => {
    assert.deepEqual(googleCalendarDisconnectRequest(), {
      path: GOOGLE_CALENDAR_CONNECTION_PATH,
      init: { method: "DELETE" },
    })

    const request = googleCalendarEventsRequest(
      "2026-09-06T00:00:00+09:00",
      "2026-09-07T00:00:00+09:00",
    )
    assert.equal(request.init.cache, "no-store")
    assert.equal(request.path.startsWith(`${GOOGLE_CALENDAR_EVENTS_PATH}?`), true)
    const query = new URL(request.path, "https://renote.example").searchParams
    assert.equal(query.get("start_at"), "2026-09-06T00:00:00+09:00")
    assert.equal(query.get("end_at"), "2026-09-07T00:00:00+09:00")
  })
})

describe("Google Calendar panel contracts", () => {
  it("shows loading before the connection is known", () => {
    assert.deepEqual(googleCalendarPanelState(), {
      kind: "loading",
      statusLabel: "読み込み中...",
      actionLabel: null,
    })
  })

  it("leaves loading after a connection error so the panel can retry", () => {
    assert.deepEqual(googleCalendarPanelState(undefined, "読み込みに失敗しました"), {
      kind: "error",
      statusLabel: "読み込みに失敗しました",
      actionLabel: "再読み込み",
    })
  })

  it("offers connect while disconnected", () => {
    assert.deepEqual(
      googleCalendarPanelState({ connected: false, google_account_email: null }),
      {
        kind: "disconnected",
        statusLabel: "未接続です。",
        actionLabel: "Google と接続",
      },
    )
  })

  it("hides the account address and offers disconnect after connection", () => {
    assert.deepEqual(
      googleCalendarPanelState({
        connected: true,
        google_account_email: "owner@example.com",
      }),
      {
        kind: "connected",
        statusLabel: "接続済み",
        actionLabel: "接続解除",
      },
    )
  })

  it("shows only known callback notices without rendering provider errors", () => {
    assert.match(googleCalendarCallbackNotice("cancelled") ?? "", /キャンセル/)
    assert.match(googleCalendarCallbackNotice("failed") ?? "", /未接続/)
    assert.equal(googleCalendarCallbackNotice("private-code"), null)
    assert.equal(googleCalendarCallbackNotice(["invalid", "session"]), null)
  })

  it("認証結果の案内だけをURLから取り除き、再読み込みで繰り返さない", () => {
    for (const reason of ["cancelled", "session", "invalid", "failed"]) {
      const url = new URL(`https://app.example/calendar?date=2026-12-16&google_calendar=${reason}&view=week#google-calendar`)
      assert.ok(googleCalendarCallbackNotice(url.searchParams.get("google_calendar") ?? undefined))
      const clean = calendarUrlAfterNotice(url.href)
      assert.equal(clean, "/calendar?date=2026-12-16&view=week#google-calendar")
      const reload = new URL(clean, url)
      assert.equal(googleCalendarCallbackNotice(reload.searchParams.get("google_calendar") ?? undefined), null)
      assert.equal(calendarUrlAfterNotice(reload.href), null)
    }
  })

  it("設定画面の認証結果もURLから取り除く", () => {
    const url = new URL("https://app.example/settings/calendar?google_calendar=cancelled#google-calendar")
    assert.equal(calendarUrlAfterNotice(url.href), "/settings/calendar#google-calendar")
  })

  it("案内を表示しないURLや別の画面では履歴を変更しない", () => {
    for (const path of ["/calendar", "/calendar?google_calendar=other", "/calendar?google_calendar=session&google_calendar=failed", "/tasks?google_calendar=session", "/settings/calendar"]) {
      assert.equal(calendarUrlAfterNotice("https://app.example" + path), null)
    }
  })
})

describe("Google Calendar calendar-screen notices", () => {
  const writeScope = "https://www.googleapis.com/auth/calendar.events"

  it("hides the calendar notice while loading and when the connection is healthy", () => {
    assert.deepEqual(googleCalendarCalendarNotices(), [])
    assert.deepEqual(
      googleCalendarCalendarNotices({
        connected: true,
        scope: writeScope,
        last_sync_error: null,
      }),
      [],
    )
  })

  it("offers a settings link while disconnected", () => {
    assert.deepEqual(
      googleCalendarCalendarNotices({ connected: false, scope: null, last_sync_error: null }),
      [{ kind: "link", href: "/settings/calendar#google-calendar", label: "Google カレンダーを接続 →" }],
    )
  })

  it("asks to reconnect only for sync errors, missing write scope, or a failed check", () => {
    assert.deepEqual(
      googleCalendarCalendarNotices({
        connected: true,
        scope: writeScope,
        last_sync_error: "token",
      }),
      [{
        kind: "link",
        href: "/settings/calendar#google-calendar",
        label: "Google カレンダーの予定を取得できません。再接続してください →",
      }],
    )
    assert.deepEqual(
      googleCalendarCalendarNotices({
        connected: true,
        scope: "https://www.googleapis.com/auth/calendar.readonly",
        last_sync_error: null,
      }),
      [{
        kind: "link",
        href: "/settings/calendar#google-calendar",
        label: "Google カレンダーへの書き戻しには再接続が必要です →",
      }],
    )
    assert.deepEqual(googleCalendarCalendarNotices(undefined, "読み込みに失敗しました"), [
      { kind: "retry", label: "Google カレンダーの接続を確認できませんでした" },
    ])
  })
})
