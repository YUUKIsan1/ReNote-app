import { CalendarClient } from "@/components/calendar/CalendarClient"
import { GoogleCalendarCalendarStatus } from "@/components/calendar/GoogleCalendarCalendarStatus"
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

  return (
    <div className="space-y-4">
      <CalendarClient key={date} initialDate={date} projectId={projectId}>
        {!projectId && (
          <div className="mx-auto w-full max-w-[1120px] px-5 pb-8 md:px-8">
            <GoogleCalendarCalendarStatus notice={notice} />
          </div>
        )}
      </CalendarClient>
    </div>
  )
}
