import Link from "next/link"
import { CalendarDays } from "lucide-react"
import { ChannelScreenHeader } from "@/components/channels/ChannelScreenHeader"
import { GoogleCalendarNotice, GoogleCalendarPanel } from "@/components/calendar/GoogleCalendarPanel"
import { JapaneseHolidaysRow } from "@/components/settings/JapaneseHolidaysRow"
import { googleCalendarCallbackNotice } from "@/lib/google-calendar/contracts"

export default async function SettingsCalendarPage({
  searchParams,
}: {
  searchParams: Promise<{ google_calendar?: string | string[] }>
}) {
  const params = await searchParams
  const notice = googleCalendarCallbackNotice(params.google_calendar)

  return (
    <main className="mx-auto w-full max-w-3xl px-5 py-6 sm:py-8">
      <ChannelScreenHeader backHref="/settings" backLabel="設定" title="カレンダー" />
      <div className="mt-8">
        <section className="scroll-mt-28 rounded-md border border-border-default bg-card p-4" id="settings-calendar-holidays">
          <div className="flex items-center gap-2">
            <CalendarDays aria-hidden className="h-4 w-4 text-brand" />
            <h2 className="text-sm font-semibold text-text-primary">表示</h2>
          </div>
          <p className="mt-2 text-xs leading-5 text-text-muted">
            カレンダーに日本の祝日を表示するかを選べます。
          </p>
          <div className="mt-3">
            <JapaneseHolidaysRow />
          </div>
        </section>
        <section className="mt-4 scroll-mt-28" id="google-calendar">
          {notice && <GoogleCalendarNotice message={notice} />}
          <GoogleCalendarPanel />
        </section>
        <p className="mt-3 text-xs leading-5 text-text-muted">
          予定の確認は{" "}
          <Link
            className="font-semibold text-text-secondary underline-offset-2 hover:text-text-primary hover:underline"
            href="/calendar"
          >
            カレンダー
          </Link>
          から開けます。
        </p>
      </div>
    </main>
  )
}
