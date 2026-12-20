import { JournalClient } from "@/components/journal/JournalClient"

export default async function JournalPage({
  searchParams,
}: {
  searchParams: Promise<{ date?: string | string[] }>
}) {
  const date = (await searchParams).date
  return <JournalClient initialDate={typeof date === "string" ? date : undefined} />
}
