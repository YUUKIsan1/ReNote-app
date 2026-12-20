import type { Metadata } from "next"
import { notFound } from "next/navigation"
import { PublicEventPage } from "@/components/calendar/PublicEventPage"
import { resolveConfiguredApiBaseUrl } from "@/lib/api/api-routing"
import type { PublicEvent } from "@/lib/api/event-registration"

export const metadata: Metadata = {
  title: "イベント | ReNote",
  description: "イベントの詳細と申し込み",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
}

export default async function EventPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params
  if (!/^[A-Za-z0-9]{24}$/.test(slug)) notFound()
  const path = `/api/v1/events/${slug}`
  const response = await fetch(resolveConfiguredApiBaseUrl(path) + path, { cache: "no-store", redirect: "error" })
  if (response.status === 404) notFound()
  if (!response.ok) throw new Error("イベントを取得できませんでした")
  const event: PublicEvent = await response.json()
  return <PublicEventPage key={slug} slug={slug} event={event} />
}
