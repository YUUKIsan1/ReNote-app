import assert from "node:assert/strict"
import test from "node:test"
import { calendarFile, eventTime, googleCalendarLink } from "./event-export.ts"
import { publicEventPath } from "../api/api-routing.ts"
import { createLoginPath, isPublicReaderPath, guestRegisterReturnPath } from "../auth/redirects.ts"

const event = {
  title: "読書会,春;夜",
  location: "展示室",
  description: "本".repeat(60) + "\r\nEND:VEVENT\r\nATTENDEE:example",
  start_at: "2030-06-01T14:00:00Z", end_at: "2030-06-01T15:00:00Z",
  host: { username: "example", display_name: "主催者", avatar_url: "" }, remaining: 1,
}

test("event calendar exports use UTC, escape injected lines, fold UTF-8, and omit private fields", () => {
  const data = { ...event, online_url: "https://example.invalid/meeting" }
  const file = calendarFile(data, "fixture")
  assert.ok(file.endsWith("END:VCALENDAR\r\n"))
  assert.ok(file.split("\r\n").every(line => Buffer.byteLength(line) <= 75))
  assert.match(file, /SUMMARY:読書会\\,春\\;夜/)
  assert.equal(file.split("\r\nEND:VEVENT\r\n").length, 2)
  assert.ok(file.includes("DTSTART:20300601T140000Z"))
  const url = new URL(googleCalendarLink(data))
  assert.equal(url.searchParams.get("dates"), "20300601T140000Z/20300601T150000Z")
  assert.equal(url.searchParams.get("text"), event.title)
  assert.doesNotMatch(file + url.href, /meeting/)
  assert.match(eventTime(event).hours, /^23:00 〜 2030年6月2日.*00:00$/)
})

test("the login return path preserves the public event", () => {
  const path = publicEventPath("ExampleEventToken1234567")
  assert.ok(isPublicReaderPath(path))
  assert.equal(guestRegisterReturnPath(path), path)
  assert.equal(new URL(createLoginPath(path), "https://example.invalid").searchParams.get("next"),path)
})
