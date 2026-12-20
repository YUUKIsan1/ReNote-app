import assert from "node:assert/strict";
import test from "node:test";
import { chooseCalendarEventSlot, createCalendarEvent, updateCalendarEvent, CalendarEventNotFoundError, CalendarEventValidationError } from "../src/calendar-event-writes.ts";

function clientWith(rows) {
  const calls = [];
  return { calls, async query(text, values) { calls.push({ text, values }); return { rows: rows.shift() ?? [] }; } };
}
const input = { calendar_list_id: "2", title: " Meet ", start_at: "2026-06-02T10:00:00+09:00", end_at: "2026-06-02T10:30:00+09:00", participant_user_ids: ["8"] };

test("calendar event creation persists event, participants, and invitations atomically", async () => {
  const client = clientWith([[], [{ id: 2 }], [{ id: 8 }], [{ id: 9 }], [], [], []]);
  assert.deepEqual(await createCalendarEvent(client, "7", input), { event: { id: "9" } });
  assert.deepEqual(client.calls.map((call) => call.text.trim().split(/\s+/).slice(0, 3).join(" ")),
    ["BEGIN", "SELECT id FROM", "SELECT id FROM", "INSERT INTO calendar_events", "INSERT INTO calendar_event_participants", "INSERT INTO notifications", "COMMIT"]);
});

test("calendar event creation rejects invalid time before starting a transaction", async () => {
  const client = clientWith([]);
  await assert.rejects(createCalendarEvent(client, "7", { ...input, end_at: input.start_at }), CalendarEventValidationError);
  assert.equal(client.calls.length, 0);
});

test("calendar event update syncs participants and resets responses only when schedule changes", async () => {
  const client = clientWith([[], [{ id: 2 }], [{ id: 9, visibility: "private", start_at: new Date("2026-06-02T01:00:00Z"), end_at: new Date("2026-06-02T01:30:00Z") }], [{ id: 8 }], [{ user_id: 10 }], [], [], [], [], [], []]);
  await updateCalendarEvent(client, "7", "9", { ...input, start_at: "2026-06-02T10:05:00+09:00", end_at: "2026-06-02T10:35:00+09:00" });
  assert.ok(client.calls.some((call) => call.text.includes("DELETE FROM calendar_event_participants")));
  assert.ok(client.calls.some((call) => call.text.includes("INSERT INTO calendar_event_participants")));
  assert.ok(client.calls.some((call) => call.text.includes("response_status = 'needs_action'")));
  assert.ok(client.calls.some((call) => call.text.includes("INSERT INTO notifications")));
});

test("calendar event update hides another user's event and rolls back", async () => {
  const client = clientWith([[], [{ id: 2 }], [], []]);
  await assert.rejects(updateCalendarEvent(client, "7", "9", input), CalendarEventNotFoundError);
  assert.equal(client.calls.at(-1).text, "ROLLBACK");
});

test("calendar event creation stores valid meet candidates only", async () => {
  const client = clientWith([[], [{ id: 2 }], [{ id: 9 }], []]);
  await createCalendarEvent(client, "7", { ...input, participant_user_ids: undefined, meet_candidates: ["2026-06-03T10:00:00+09:00", "not-a-date"] });
  const insert = client.calls.find((call) => call.text.includes("INSERT INTO calendar_events"));
  assert.equal(insert.values[7], JSON.stringify(["2026-06-03T01:00:00.000Z"]));
});

const meetRow = {
  id: 9, user_id: 7, title: "Meet調整", description: "",
  start_at: new Date("2026-06-02T01:00:00Z"), end_at: new Date("2026-06-02T01:30:00Z"),
  google_event_id: null, meet_candidates: ["2026-06-03T01:00:00.000Z", "2026-06-04T01:00:00.000Z"],
};

test("choose slot confirms a candidate for the owner and notifies participants", async () => {
  const client = clientWith([[], [meetRow], [], [], [], []]);
  const result = await chooseCalendarEventSlot(client, "7", "9", "2026-06-04T10:00:00+09:00");
  assert.deepEqual(result, { event: { id: "9" } });
  const update = client.calls.find((call) => call.text.includes("meet_candidates = NULL"));
  assert.equal(update.values[1], "2026-06-04T01:00:00.000Z");
  assert.equal(update.values[2], "2026-06-04T01:30:00.000Z");
  assert.ok(client.calls.some((call) => call.text.includes("予定が確定しました")));
  assert.equal(client.calls.at(-1).text, "COMMIT");
});

test("choose slot lets a participant pick a slot and notifies the owner", async () => {
  const client = clientWith([[], [meetRow], [{ user_id: 8 }], [], [], [], [], []]);
  await chooseCalendarEventSlot(client, "8", "9", "2026-06-03T10:00:00+09:00");
  assert.ok(client.calls.some((call) => call.text.includes("response_status = 'accepted'")));
  assert.ok(client.calls.some((call) => call.text.includes("の枠を選びました")));
  assert.equal(client.calls.at(-1).text, "COMMIT");
});

test("choose slot rejects a time that is not a candidate", async () => {
  const client = clientWith([[], [meetRow], []]);
  await assert.rejects(chooseCalendarEventSlot(client, "7", "9", "2026-06-05T10:00:00+09:00"), CalendarEventValidationError);
  assert.equal(client.calls.at(-1).text, "ROLLBACK");
});

test("choose slot hides the event from non-participants", async () => {
  const client = clientWith([[], [meetRow], [], []]);
  await assert.rejects(chooseCalendarEventSlot(client, "8", "9", "2026-06-03T10:00:00+09:00"), CalendarEventNotFoundError);
  assert.equal(client.calls.at(-1).text, "ROLLBACK");
});

test("shared list creation checks membership under lock and uses only the author's Google connection", async () => {
  const client = clientWith([[], [], [{ ready: true }], [{ id: 2 }], [{ member: true }], [{ id: 9 }], [], []]);
  await createCalendarEvent(client, "7", { ...input, participant_user_ids: [] }, { SECRET_KEY_BASE: "fixture" });
  assert.match(client.calls[3].text, /FOR SHARE/);
  assert.match(client.calls[4].text, /calendar_list_memberships/);
  assert.equal(client.calls[5].values[0], "7");
  assert.match(client.calls[7].text, /FROM google_calendar_connections WHERE user_id/);
  assert.deepEqual(client.calls[7].values, ["7"]);
  const revoked = clientWith([[], [], [{ ready: true }], [{ id: 2 }], [], []]);
  await assert.rejects(createCalendarEvent(revoked, "7", input), CalendarEventNotFoundError);
  assert.equal(revoked.calls.at(-1).text, "ROLLBACK");
});
