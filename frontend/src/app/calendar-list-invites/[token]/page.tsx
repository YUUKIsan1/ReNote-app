import { CalendarInviteClient } from "@/components/calendar/CalendarInviteClient"

export const metadata = { referrer: "no-referrer", robots: { index: false, follow: false } }

export default async function CalendarInvitePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params
  return <CalendarInviteClient key={token} token={token} />
}
