import { ScheduleCreationScreen } from "@/components/calendar/CalendarCreationScreen"

export default async function CalendarEventNewPage({
  searchParams,
}: {
  searchParams: Promise<{ date?: string | string[] }>
}) {
  const date = (await searchParams).date
  return <ScheduleCreationScreen initialDate={typeof date === "string" ? date : undefined} />
}
