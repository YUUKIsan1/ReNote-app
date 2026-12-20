import { MeetCreationScreen } from "@/components/calendar/CalendarCreationScreen"

export default async function CalendarMeetNewPage({
  searchParams,
}: {
  searchParams: Promise<{ date?: string | string[] }>
}) {
  const date = (await searchParams).date
  return <MeetCreationScreen initialDate={typeof date === "string" ? date : undefined} />
}
