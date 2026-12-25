import type { PublicEvent } from "../api/event-registration.ts"

const tokyo = { timeZone: "Asia/Tokyo" }
const day = new Intl.DateTimeFormat("ja-JP", { ...tokyo, year: "numeric", month: "long", day: "numeric", weekday: "short" })
const time = new Intl.DateTimeFormat("ja-JP", { ...tokyo, hour: "2-digit", minute: "2-digit", hourCycle: "h23" })

export function eventTime(event: PublicEvent) {
  const start = new Date(event.start_at)
  const end = new Date(event.end_at)
  const sameDay = day.format(start) === day.format(end)
  return { day: day.format(start), hours: `${time.format(start)} 〜 ${sameDay ? "" : day.format(end) + " "}${time.format(end)}` }
}

function utc(value: string) {
  return new Date(value).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "")
}

function escapeText(text: string) {
  return text.replace(/[\\;,]/g, "\\$&").replace(/\r\n?|\n/g, "\\n")
}

// RFC 5545 folds at 75 octets. Never split a multibyte character.
function fold(line: string) {
  const encoder = new TextEncoder()
  let result = ""
  let bytes = 0
  for (const char of line) {
    const size = encoder.encode(char).length
    if (bytes + size > 75) {
      result += "\r\n "
      bytes = 1
    }
    result += char
    bytes += size
  }
  return result
}

export function calendarFile(event: PublicEvent, slug: string) {
  return [
    "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//ReNote//Event//JA", "BEGIN:VEVENT",
    "UID:" + escapeText(slug) + "@renote", "DTSTAMP:" + utc(new Date().toISOString()),
    "DTSTART:" + utc(event.start_at), "DTEND:" + utc(event.end_at),
    "SUMMARY:" + escapeText(event.title), "LOCATION:" + escapeText(event.location),
    "DESCRIPTION:" + escapeText(event.description), "END:VEVENT", "END:VCALENDAR", "",
  ].map(fold).join("\r\n")
}

export function googleCalendarLink(event: PublicEvent) {
  const params = new URLSearchParams({
    action: "TEMPLATE", text: event.title, details: event.description, location: event.location,
    dates: utc(event.start_at) + "/" + utc(event.end_at), ctz: "Asia/Tokyo",
  })
  return "https://calendar.google.com/calendar/render?" + params.toString()
}
