import { CalendarClient } from "@/components/calendar/CalendarClient"
import { GoogleCalendarNotice, GoogleCalendarPanel } from "@/components/calendar/GoogleCalendarPanel"
import { googleCalendarCallbackNotice } from "@/lib/google-calendar/contracts"

export default async function CalendarPage({
  searchParams,
}: {
  searchParams: Promise<{ date?: string | string[]; project_id?: string | string[]; google_calendar?: string | string[] }>
}) {
  const params = await searchParams
  const notice = googleCalendarCallbackNotice(params.google_calendar)
  const date = typeof params.date === "string" ? params.date : undefined
  const projectId = typeof params.project_id === "string" && /^\d+$/.test(params.project_id)
    ? params.project_id
    : undefined
  const dateKey =
    date && /^\d{4}-\d{2}-\d{2}$/.test(date)
      ? date
      : new Date().toISOString().slice(0, 10)

  return (
    <div className="space-y-4">
      <CalendarClient initialDate={date} projectId={projectId} />
      {!projectId && (
        <div id="google-calendar" className="mx-auto w-full max-w-[1120px] scroll-mt-4 px-5 pb-8 md:px-8">
          {notice && <GoogleCalendarNotice message={notice} />}
          <GoogleCalendarPanel dateKey={dateKey} />
        </div>
      )}
    </div>
  )
}
