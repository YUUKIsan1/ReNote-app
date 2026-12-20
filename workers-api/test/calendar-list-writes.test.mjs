import assert from "node:assert/strict";
import test from "node:test";
import { createCalendarList, deleteCalendarList, updateCalendarList, CalendarListNotFoundError, CalendarListValidationError } from "../src/calendar.ts";

function clientWith(rows) {
  const calls = [];
  return { calls, async query(text, values) { calls.push({ text, values }); return { rows: rows.shift() ?? [] }; } };
}

test("calendar list create uses Rails defaults and validates colors before insert", async () => {
  await assert.rejects(createCalendarList(clientWith([]), "7", { name: "会議", color: "neon" }), CalendarListValidationError);
  const client = clientWith([[{ id: 2, name: "会議", color: "brand", visible: true }]]);
  assert.deepEqual(await createCalendarList(client, "7", { name: " 会議 " }), { list: { id: "2", name: "会議", color: "brand", visible: true } });
  assert.deepEqual(client.calls[0].values, ["7", "会議", "brand", true]);
});

test("calendar list update is owner scoped and preserves omitted fields", async () => {
  const client = clientWith([[{ id: 2, name: "集中", color: "emerald", visible: false }]]);
  assert.equal((await updateCalendarList(client, "7", "2", { name: "集中" })).list.name, "集中");
  assert.deepEqual(client.calls[0].values, ["2", "7", "集中", null, null]);
  await assert.rejects(updateCalendarList(clientWith([[]]), "7", "2", { name: "x" }), CalendarListNotFoundError);
});

test("calendar list delete moves events to the oldest replacement in one transaction", async () => {
  const client = clientWith([[], [{ id: 2, name: "削除対象" }], [{ ready: false }], [{ id: 3, name: "仕事", color: "indigo", visible: true }], [], [], []]);
  assert.deepEqual(await deleteCalendarList(client, "7", "2"), { replacement_list: { id: "3", name: "仕事", color: "indigo", visible: true } });
  assert.match(client.calls[0].text, /BEGIN/);
  assert.match(client.calls[4].text, /UPDATE calendar_events/);
  assert.match(client.calls[6].text, /COMMIT/);
});

test("calendar list delete creates a replacement when deleting the only list", async () => {
  const client = clientWith([[], [{ id: 2, name: "マイカレンダー" }], [{ ready: false }], [], [{ id: 3, name: "予定", color: "indigo", visible: true }], [], [], []]);
  const result = await deleteCalendarList(client, "7", "2");
  assert.equal(result.replacement_list.name, "予定");
  assert.match(client.calls[4].text, /INSERT INTO calendar_lists/);
});
