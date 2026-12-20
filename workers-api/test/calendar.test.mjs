import assert from "node:assert/strict";
import test from "node:test";
import { calendarRange, queryCalendar } from "../src/calendar.ts";

function clientWith(rows) {
  const calls = [];
  return { calls, async query(text, values) { calls.push({ text, values }); return { rows: rows.shift() ?? [] }; } };
}

test("calendar range preserves explicit instants and defaults to a 31-day Tokyo month range", () => {
  assert.deepEqual(calendarRange("2026-06-01T00:00:00+09:00", "2026-06-08T00:00:00+09:00"), {
    startAt: "2026-05-31T15:00:00.000Z", endAt: "2026-06-07T15:00:00.000Z",
  });
  assert.equal(calendarRange("2026-06-01 00:00:00", "2026-06-02 00:00:00").startAt, "2026-05-31T15:00:00.000Z");
  const range = calendarRange(undefined, undefined, new Date("2026-09-18T00:00:00Z"));
  assert.equal(range.startAt, "2026-08-31T15:00:00.000Z");
  assert.equal(range.endAt, "2026-10-01T15:00:00.000Z");
});

test("calendar read creates the default list and keeps detailed, task, busy, and connection envelopes", async () => {
  const client = clientWith([
    [], [{ ready: false }], [{ id: 1, name: "マイカレンダー", color: "brand", visible: true }],
    [{ id: 10, title: "自分の予定", description: "detail", start_at: new Date("2026-06-02T01:00:00Z"), end_at: new Date("2026-06-02T02:00:00Z"), calendar_list_id: 1, calendar_list_name: "マイカレンダー", color: "brand", owner_id: 7, username: "owner", public_id: "rn_owner", participant_response_status: null, can_edit: true }],
    [{ event_id: 10, user_id: 8, username: "peer", public_id: "rn_peer" }],
    [{ id: 11, title: "Shared", description: "shared", start_at: new Date("2026-06-02T03:00:00Z"), end_at: new Date("2026-06-02T04:00:00Z"), calendar_list_id: 2, calendar_list_name: "Peer", color: "sky", owner_id: 8, username: "peer", public_id: "rn_peer", participant_response_status: "needs_action", can_edit: false }],
    [{ event_id: 11, user_id: 7, username: "owner", public_id: "rn_owner" }],
    [{ id: 20, title: "AIタスク", objective: "work", scheduled_at: new Date("2026-06-02T05:00:00Z"), time_budget_minutes: 30, username: "owner", public_id: "rn_owner" }],
    [{ id: 12, start_at: new Date("2026-06-02T06:00:00Z"), end_at: new Date("2026-06-02T07:00:00Z"), owner_id: 8, username: "peer", public_id: "rn_peer" }],
    [{ id: 30, connected_at: new Date("2026-05-01T00:00:00Z"), user_id: 8, username: "peer", public_id: "rn_peer" }],
  ]);
  const payload = await queryCalendar(client, "7", { startAt: "2026-05-31T15:00:00.000Z", endAt: "2026-06-07T15:00:00.000Z" });
  assert.equal(payload.lists[0].id, "1");
  assert.deepEqual(payload.events.map((event) => event.id), ["10", "11", "task-20", "busy-12"]);
  assert.equal(payload.events[3].title, "予定あり");
  assert.equal(payload.events[1].participant_response_status, "needs_action");
  assert.equal(payload.connections[0].user.id, "8");
  assert.match(client.calls[0].text, /ON CONFLICT \(user_id, name\) DO NOTHING/);
  assert.match(client.calls[8].text, /visibility = 'busy'/);
});

test("project calendar returns only accessible tasks from the requested project", async () => {
  const client = clientWith([
    [], [{ ready: false }], [{ id: 1, name: "マイカレンダー", color: "brand", visible: true }],
    [{ id: 20, title: "Project task", objective: "work", scheduled_at: new Date("2026-06-02T05:00:00Z"), time_budget_minutes: 30, owner_id: 7, username: "owner", public_id: "rn_owner" }],
  ]);

  const payload = await queryCalendar(
    client,
    "7",
    { startAt: "2026-05-31T15:00:00.000Z", endAt: "2026-06-07T15:00:00.000Z" },
    { projectId: "42" },
  );

  assert.deepEqual(payload.events.map((event) => event.id), ["task-20"]);
  assert.match(client.calls[3].text, /t\.project_id = \$4::bigint/);
  assert.match(client.calls[3].text, /project_memberships/);
  assert.match(client.calls[3].text, /vis\.user_id = \$1::bigint OR pm\.user_id = \$1::bigint/);
  assert.deepEqual(client.calls[3].values, ["7", "2026-05-31T15:00:00.000Z", "2026-06-07T15:00:00.000Z", "42"]);
});

test("project calendar rejects ids outside the Postgres bigint range before the task query", async () => {
  const client = clientWith([[], [{ ready: false }], [{ id: 1, name: "マイカレンダー", color: "brand", visible: true }]]);

  const payload = await queryCalendar(
    client,
    "7",
    { startAt: "2026-05-31T15:00:00.000Z", endAt: "2026-06-07T15:00:00.000Z" },
    { projectId: "9223372036854775808" },
  );

  assert.deepEqual(payload.events, []);
  assert.equal(client.calls.length, 3);
});
