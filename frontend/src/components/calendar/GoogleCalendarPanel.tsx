"use client"

import { ActionLabel, RetryLabel } from "@/components/common/ActionFeedback"
import { useEffect, useState } from "react"
import * as api from "@/lib/api/google-calendar"
import { ApiException, userFacingApiError } from "@/lib/api/client"
import { GOOGLE_CALENDAR_CHANGED_EVENT, GOOGLE_CALENDAR_CONNECTION_WAIT_MS } from "@/lib/google-calendar/events"
import {
  calendarUrlAfterNotice,
  googleCalendarPanelState,
} from "@/lib/google-calendar/contracts"
import {
  setGoogleCalendarVisibility,
  useGoogleCalendarVisibility,
} from "@/lib/google-calendar/visibility"
import type {
  GoogleCalendarConnection,
} from "@/types/google-calendar"

const GOOGLE_CALENDAR_EVENTS_SCOPE = "https://www.googleapis.com/auth/calendar.events"

type Props = { dateKey: string }

function loadErrorMessage(reason: unknown): string {
  if (reason instanceof ApiException && reason.error.code === "aborted") {
    return "接続の確認がタイムアウトしました。再読み込みしてください。"
  }
  return userFacingApiError(reason, "読み込みに失敗しました")
}

export function GoogleCalendarNotice({ message }: { message: string }) {
  useEffect(() => {
    // Keep the current notice visible without replaying it on reload or adding a history entry.
    const clean = calendarUrlAfterNotice(window.location.href)
    if (clean) window.history.replaceState(null, "", clean)
  }, [message])

  return <p role="status" className="mb-3 text-sm text-text-primary">{message}</p>
}

export function GoogleCalendarPanel({ dateKey }: Props) {
  const googleCalendarVisible = useGoogleCalendarVisibility()
  const [connection, setConnection] = useState<GoogleCalendarConnection>()
  const [pendingAction, setPendingAction] = useState<"connect" | "disconnect" | null>(null)
  const busy = pendingAction !== null
  const [error, setError] = useState<string>()
  const [reloadToken, setReloadToken] = useState(0)

  useEffect(() => {
    let active = true
    const timer = window.setTimeout(() => {
      if (!active) return
      setError(loadErrorMessage(new ApiException(0, { code: "aborted", message: "aborted" })))
    }, GOOGLE_CALENDAR_CONNECTION_WAIT_MS)

    api
      .fetchGoogleCalendarConnectionShared()
      .then((nextConnection) => {
        if (!active) return
        window.clearTimeout(timer)
        setError(undefined)
        setConnection(nextConnection)
      })
      .catch((reason: unknown) => {
        if (!active) return
        window.clearTimeout(timer)
        setError(loadErrorMessage(reason))
      })

    return () => {
      active = false
      window.clearTimeout(timer)
    }
  }, [reloadToken])

  const connect = async () => {
    setPendingAction("connect")
    setError(undefined)
    try {
      window.location.href = (await api.startGoogleCalendarOAuth()).authorization_url
    } catch (reason: unknown) {
      setError(userFacingApiError(reason, "接続に失敗しました"))
      setPendingAction(null)
    }
  }

  const disconnect = async () => {
    setPendingAction("disconnect")
    setError(undefined)
    try {
      await api.disconnectGoogleCalendar()
      setConnection((current) =>
        current ? { ...current, connected: false } : current,
      )
      window.dispatchEvent(new Event(GOOGLE_CALENDAR_CHANGED_EVENT))
    } catch (reason: unknown) {
      setError(userFacingApiError(reason, "解除に失敗しました"))
    } finally {
      setPendingAction(null)
    }
  }

  const retry = () => {
    setConnection(undefined)
    setError(undefined)
    setReloadToken((current) => current + 1)
  }

  const panelState = googleCalendarPanelState(connection, error)

  return (
    <section className="rounded-lg border border-border-default bg-card p-4" data-testid="google-calendar-panel">
      <h2 className="text-sm font-semibold text-text-primary">Google カレンダー</h2>
      <p className="mt-1 text-xs text-text-muted">
        <a className="hover:text-text-primary" href={`/calendar?date=${dateKey}&view=day`}>日</a>
        {" / "}
        <a className="hover:text-text-primary" href={`/calendar?date=${dateKey}&view=week`}>週</a>
      </p>
      {panelState.kind === "loading" ? (
        <p className="mt-3 text-sm text-text-secondary" role="status">{panelState.statusLabel}</p>
      ) : panelState.kind === "error" ? (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-status-failed" role="alert">{panelState.statusLabel}</p>
          <button
            className="action-secondary"
            onClick={retry}
            type="button"
          >
            <RetryLabel />
          </button>
        </div>
      ) : panelState.kind === "disconnected" ? (
        <>
          <p className="mt-3 text-sm text-text-secondary">{panelState.statusLabel}</p>
          <button
            aria-busy={pendingAction === "connect"}
            className="action-primary mt-3"
            disabled={busy}
            onClick={() => void connect()}
            type="button"
          >
            <ActionLabel busy={pendingAction === "connect"} pendingText="接続中…">{panelState.actionLabel}</ActionLabel>
          </button>
        </>
      ) : (
        <>
          <p className="mt-3 text-sm text-text-secondary">{panelState.statusLabel}</p>
          <label className="mt-3 flex min-h-10 cursor-pointer items-center justify-between gap-3 rounded-md border border-border-default px-3 py-2 text-sm font-semibold text-text-secondary">
            <span>Google予定を表示</span>
            <input
              checked={googleCalendarVisible}
              className="h-4 w-4 accent-brand"
              onChange={(event) => setGoogleCalendarVisibility(event.target.checked)}
              type="checkbox"
            />
          </label>
          <button
            aria-busy={pendingAction === "disconnect"}
            className="action-danger mt-3"
            disabled={busy}
            onClick={() => void disconnect()}
            type="button"
          >
            <ActionLabel busy={pendingAction === "disconnect"} pendingText="解除中…">{panelState.actionLabel}</ActionLabel>
          </button>
          {connection && !(connection.scope ?? "").split(/\s+/).includes(GOOGLE_CALENDAR_EVENTS_SCOPE) ? (
            <div className="mt-3 rounded-md border border-border-default bg-primary p-3">
              <p className="text-xs text-text-secondary">
                ReNote の予定を Google カレンダーに書き戻すには、新しい権限での再接続が必要です。
              </p>
              <button
                aria-busy={pendingAction === "connect"}
                className="action-secondary mt-2"
                disabled={busy}
                onClick={() => void connect()}
                type="button"
              >
                <ActionLabel busy={pendingAction === "connect"} pendingText="接続中…">再接続する</ActionLabel>
              </button>
            </div>
          ) : null}
        </>
      )}
      {error && panelState.kind !== "error" ? (
        <p className="mt-3 text-sm text-status-failed" role="alert">{error}</p>
      ) : null}
    </section>
  )
}
