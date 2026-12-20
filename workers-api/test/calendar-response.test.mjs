import assert from "node:assert/strict";
import test from "node:test";
import { respondToCalendarEvent, CalendarParticipantNotFoundError, CalendarResponseRequestError } from "../src/calendar.ts";

function client(rows) { return { async query(text, values) { assert.match(text, /user_id = \$2/); assert.deepEqual(values, ["9", "7", "accepted"]); return { rows }; } }; }

test("calendar response updates only the authenticated participant", async () => {
  assert.deepEqual(await respondToCalendarEvent(client([{ calendar_event_id: 9, response_status: "accepted" }]), "7", "9", "accepted"),
    { event: { id: "9" }, response_status: "accepted" });
});
test("calendar response rejects invalid status before SQL and hides non-participants", async () => {
  await assert.rejects(respondToCalendarEvent({ query() { throw new Error("not called"); } }, "7", "9", "needs_action"), CalendarResponseRequestError);
  await assert.rejects(respondToCalendarEvent(client([]), "7", "9", "accepted"), CalendarParticipantNotFoundError);
});
