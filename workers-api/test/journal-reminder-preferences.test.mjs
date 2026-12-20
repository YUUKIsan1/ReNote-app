import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  JournalReminderPreferenceRequestError,
  queryJournalReminderPreference,
  updateJournalReminderPreference,
} from "../src/journal-reminder-preferences.ts";

function clientWith(rows) {
  const calls = [];
  return { calls, async query(text, values) { calls.push({ text, values }); return { rows: rows.shift() ?? [] }; } };
}

test("journal reminder preference reads only the authenticated user's settings", async () => {
  const client = clientWith([[{ journal_reminder_enabled: false, journal_reminder_time: "21:00" }]]);
  assert.deepEqual(await queryJournalReminderPreference(client, "7"), { reminder: { enabled: false, time: "21:00" } });
  assert.deepEqual(client.calls[0].values, ["7"]);
  assert.match(client.calls[0].text, /WHERE id = \$1::bigint/);
});

test("journal reminder preference preserves omitted fields and casts Rails boolean values", async () => {
  const client = clientWith([[{ journal_reminder_enabled: false, journal_reminder_time: "20:30" }]]);
  const payload = await updateJournalReminderPreference(client, "7", { enabled: "off" });
  assert.deepEqual(payload, { reminder: { enabled: false, time: "20:30" } });
  assert.deepEqual(client.calls[0].values, ["7", false, null, true, false]);
  assert.match(client.calls[0].text, /journal_reminder_time = CASE WHEN \$5::boolean/);
});

test("journal reminder preference rejects missing fields and invalid time before SQL", async () => {
  const client = clientWith([]);
  await assert.rejects(updateJournalReminderPreference(client, "7", {}), JournalReminderPreferenceRequestError);
  await assert.rejects(updateJournalReminderPreference(client, "7", { time: "tonight" }), /時刻はHH:MM形式/);
  assert.equal(client.calls.length, 0);
});

test("writer Hyperdrive preserves Journal reminder request errors as HTTP 400", async () => {
  const source = await readFile(new URL("../src/projects.ts", import.meta.url), "utf8");
  const start = source.indexOf("export async function withProjectWriter");
  const rest = source.slice(start);
  const end = rest.indexOf("\nexport async function", 1);
  const wrapper = end === -1 ? rest : rest.slice(0, end);
  assert.match(wrapper, /JournalReminderPreferenceRequestError/);
});
