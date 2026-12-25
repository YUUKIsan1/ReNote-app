import type { Metadata } from "next"
import { notFound } from "next/navigation"
import { PublicEventPage } from "@/components/calendar/PublicEventPage"
import { readPublicEvent } from "@/lib/api/public-event"

export const metadata: Metadata = {
  title: "イベント | ReNote",
  description: "イベントの詳細と申し込み",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
}

export default async function EventPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params
  const event = await readPublicEvent(slug)
  if (!event) notFound()
  return <PublicEventPage key={slug} slug={slug} event={event} />
}
