"use client"

import { RetryLabel } from "@/components/common/ActionFeedback"
import { GoogleCalendarNotice } from "@/components/calendar/GoogleCalendarPanel"
import Link from "next/link"
import { useContext, useEffect, useState } from "react"
import { GoogleConnectionContext } from "@/lib/google-calendar/connection-context"
import { GOOGLE_CALENDAR_CHANGED_EVENT, GOOGLE_CALENDAR_CONNECTION_WAIT_MS } from "@/lib/google-calendar/events"
import { googleCalendarCalendarNotices } from "@/lib/google-calendar/contracts"
import type { GoogleCalendarConnection } from "@/types/google-calendar"

const linkClass =
  "inline-flex min-h-11 items-center text-sm text-text-secondary outline-none hover:text-text-primary focus-visible:ring-2 focus-visible:ring-brand/40"

export function GoogleCalendarCalendarStatus({ notice }: { notice: string | null }) {
  const loadConnection = useContext(GoogleConnectionContext)
  const [connection, setConnection] = useState<GoogleCalendarConnection>()
  const [failed, setFailed] = useState(false)
  const [reloadToken, setReloadToken] = useState(0)

  useEffect(() => {
    let active = true
    const timer = window.setTimeout(() => {
      if (!active) return
      setFailed(true)
    }, GOOGLE_CALENDAR_CONNECTION_WAIT_MS)

    loadConnection()
      .then((nextConnection) => {
        if (!active) return
        window.clearTimeout(timer)
        setFailed(false)
        setConnection(nextConnection)
      })
      .catch(() => {
        if (!active) return
        window.clearTimeout(timer)
        setFailed(true)
      })

    return () => {
      active = false
      window.clearTimeout(timer)
    }
  }, [loadConnection, reloadToken])

  useEffect(() => {
    const reload = () => {
      setConnection(undefined)
      setFailed(false)
      setReloadToken((current) => current + 1)
    }
    window.addEventListener(GOOGLE_CALENDAR_CHANGED_EVENT, reload)
    return () => window.removeEventListener(GOOGLE_CALENDAR_CHANGED_EVENT, reload)
  }, [])

  const notices = googleCalendarCalendarNotices(connection, failed ? "failed" : null)
  if (!notice && notices.length === 0) return null

  return (
    <div className="space-y-2" data-testid="google-calendar-status">
      {notice ? <GoogleCalendarNotice message={notice} /> : null}
      {notices.map((item) =>
        item.kind === "retry" ? (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1" key={item.label}>
            <p className="text-sm text-text-secondary" role="alert">{item.label}</p>
            <button
              className="inline-flex min-h-11 items-center text-sm text-text-secondary outline-none hover:text-text-primary focus-visible:ring-2 focus-visible:ring-brand/40"
              onClick={() => {
                setConnection(undefined)
                setFailed(false)
                setReloadToken((current) => current + 1)
              }}
              type="button"
            >
              <RetryLabel />
            </button>
          </div>
        ) : (
          <p key={item.label}>
            <Link className={linkClass} href={item.href}>
              {item.label}
            </Link>
          </p>
        ),
      )}
    </div>
  )
}
