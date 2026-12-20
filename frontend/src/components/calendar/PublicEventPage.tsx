"use client"

import { useEffect, useState } from "react"
import { ArrowUpRight, CalendarDays, Check, Download, MapPin, Video } from "lucide-react"
import EventNotFound from "./EventNotFound"
import { ReNoteMark } from "@/components/layout/ReNoteMark"
import { ApiException } from "@/lib/api/client"
import { createSupabaseBrowserClient } from "@/lib/supabase/client"
import { createLoginPath } from "@/lib/auth/redirects"
import { publicEventPath } from "@/lib/api/api-routing"
import { cancelSeat, fetchSeat, registerSeat, type PublicEvent, type Seat } from "@/lib/api/event-registration"
import { eventTime, calendarFile, googleCalendarLink } from "@/lib/calendar/event-export"

const primary = "flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-brand px-4 font-bold text-brand-foreground hover:bg-brand-hover focus-visible:ring-2 focus-visible:ring-brand disabled:opacity-60"
const secondary = "flex min-h-12 items-center justify-center gap-2 rounded-xl border border-border-default bg-card px-3 text-sm font-semibold hover:bg-hover"

function download(event: PublicEvent, slug: string) {
  const file = new Blob([calendarFile(event, slug)], { type: "text/calendar;charset=utf-8" })
  const link = document.createElement("a")
  link.href = URL.createObjectURL(file)
  link.download = "event.ics"
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 1000)
}

export function PublicEventPage({ event, slug }: { event: PublicEvent; slug: string }) {
  const [viewer, setViewer] = useState<string | null>()
  useEffect(() => {
    const { data } = createSupabaseBrowserClient().auth.onAuthStateChange((_action, session) => {
      setViewer(session?.user.id ?? null)
    })
    return () => data.subscription.unsubscribe()
  }, [])
  // Account changes discard previous private data before requesting the new seat.
  return <EventDetail key={viewer ?? "guest"} event={event} slug={slug} viewer={viewer} />
}

function EventDetail({ event, slug, viewer }: { event: PublicEvent; slug: string; viewer?: string | null }) {
  const [seat, setSeat] = useState<Seat | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const [revision, setRevision] = useState(0)
  const [gone, setGone] = useState(false)
  const { day, hours } = eventTime(event)
  const { host } = event
  const remaining = seat ? seat.remaining : event.remaining
  const [ended, setEnded] = useState(false)
  useEffect(() => {
    const end = Date.parse(event.end_at)
    function update() { setEnded(end <= Date.now()) }
    update()
    const interval = window.setInterval(update, 10_000)
    return () => window.clearInterval(interval)
  }, [event.end_at])
  const login = createLoginPath(publicEventPath(slug))

  useEffect(() => {
    if (!viewer) return
    let active = true
    fetchSeat(slug, viewer).then(result => {
      if (active) setSeat(result)
    }).catch(reason => {
      if (!active) return
      if (reason instanceof ApiException && reason.status === 404) setGone(true)
      else setError("申し込み状況を取得できませんでした")
    })
    return () => { active = false }
  }, [viewer, slug, revision])

  async function change() {
    if (busy || !viewer || !seat) return
    setBusy(true)
    setError("")
    try {
      setSeat(await (seat.registered ? cancelSeat(slug, viewer) : registerSeat(slug, viewer)))
    } catch (reason) {
      if (reason instanceof ApiException && reason.status === 404) setGone(true)
      else if (reason instanceof ApiException && reason.error.code === "event_full") {
        setSeat({ ...seat, remaining: 0 })
        setError("満席です")
      } else setError(reason instanceof ApiException && reason.status === 422 ? reason.message : "申し込み状況を更新できませんでした")
    } finally { setBusy(false) }
  }

  if (gone) return <EventNotFound />
  const disabled = ended || remaining === 0
  return (
    <main className="min-h-dvh bg-primary text-text-primary">
      <article className="mx-auto max-w-xl px-5 pb-48 pt-6 [overflow-wrap:anywhere] sm:pt-12">
        <div className="mb-7 flex items-center gap-2 font-bold"><ReNoteMark className="size-7" />ReNote</div>
        <div className="flex items-center gap-3 rounded-2xl border border-border-default bg-brand-muted p-4">
          <CalendarDays className="shrink-0 text-brand" size={28} aria-hidden />
          <div>
            <p className="font-bold text-brand">{day}</p>
            <p className="mt-0.5 text-sm tabular-nums text-text-secondary">{hours}（日本時間）</p>
          </div>
        </div>
        <h1 className="mt-6 text-3xl font-bold leading-tight tracking-tight sm:text-4xl">{event.title}</h1>
        <a className="mt-5 flex w-fit max-w-full items-center gap-3" href={`/u/${encodeURIComponent(host.username)}`}>
          {host.avatar_url ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={host.avatar_url} referrerPolicy="no-referrer" alt="" className="size-11 shrink-0 rounded-full object-cover" />
          ) : <span className="grid size-11 shrink-0 place-items-center rounded-full bg-brand-muted font-bold text-brand">{Array.from(host.display_name || host.username)[0]}</span>}
          <span className="grid text-sm"><span className="text-xs text-text-muted">主催者</span>
            <strong>{host.display_name || host.username} <span className="font-normal text-text-secondary">@{host.username}</span></strong>
          </span>
          <ArrowUpRight size={16} className="shrink-0 text-text-muted" />
        </a>
        <div className="mt-5 flex flex-wrap items-center gap-3 text-sm">
          {ended && <span>イベントは終了しました</span>}
          {remaining !== null && <span aria-live="polite" className="rounded-full bg-brand-muted px-3 py-1.5 font-semibold text-brand">{remaining === 0 ? "満席" : `残り ${remaining} 席`}</span>}
          <span className="flex min-w-0 items-center gap-1.5 text-text-secondary"><MapPin className="shrink-0" size={17} />{event.location || "場所未定"}</span>
        </div>
        {seat?.online_url && <a className={secondary + " mt-6"} href={seat.online_url} target="_blank" rel="noreferrer"><Video size={18} />オンラインで参加する<ArrowUpRight size={16} /></a>}
        {seat?.registered && <section className="mt-6 grid gap-2">
          <h2 className="font-bold">カレンダーに追加</h2>
          <a className={secondary} href={googleCalendarLink(event)} rel="noreferrer" target="_blank">Google カレンダーに追加<ArrowUpRight size={16} /></a>
          <button className={secondary} type="button" onClick={() => download(event, slug)}><Download size={16} />.ics をダウンロード</button>
        </section>}
        {event.description && <section className="mt-7 border-t border-border-default pt-5">
          <h2 className="font-bold">イベントについて</h2>
          <p className="mt-3 whitespace-pre-wrap text-[15px] leading-7 text-text-secondary">{event.description}</p>
        </section>}
      </article>
      <footer className="fixed inset-x-0 bottom-0 border-t border-border-default bg-card px-5 pt-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))]">
        <div className="mx-auto max-w-lg text-center">
          {error && <p role="alert" className="mb-2 text-sm text-status-failed">{error}</p>}
          {seat?.organizer ? <p className="py-3 font-semibold">あなたが主催するイベントです</p>
            : seat?.registered ? <>
              <p role="status" className="flex items-center justify-center gap-2 font-semibold text-brand"><Check size={20} />申し込み済み</p>
              <button type="button" className="min-h-11 text-sm text-text-secondary underline" disabled={busy} onClick={change}>申し込みをキャンセル</button>
            </> : !seat && error ? <button type="button" onClick={() => { setError(""); setRevision(v => v + 1) }} className={primary}>再読み込み</button>
            : viewer === undefined || (viewer && !seat) ? <button className={primary} disabled>確認中…</button>
            : !viewer ? <a href={login} className={primary}>{disabled ? "ログインして申し込み状況を確認" : "ログインして申し込む"}</a>
            : <button className={primary} type="button" disabled={disabled || busy} onClick={change}>
              {ended ? "イベントは終了しました" : remaining === 0 ? "満席" : busy ? "申し込み中…" : "申し込む"}
            </button>}
        </div>
      </footer>
    </main>
  )
}
