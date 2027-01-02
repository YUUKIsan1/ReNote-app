import assert from "node:assert/strict";
import test from "node:test";
import {
  createJournalEntry, deleteJournalEntry, JournalEntryFilterError, JournalEntryNotFoundError,
  JournalEntryValidationError, queryJournalEntries, queryJournalEntry, updateJournalEntry,
} from "../src/journal-entries.ts";

const row = {
  id: "4", entry_date: "2026-08-05", mode: "focus", title: "Plan", body: "One thing",
  created_at: new Date("2026-08-05T01:00:00Z"), updated_at: new Date("2026-08-05T01:00:00Z"),
};

function clientWith(rows) {
  const calls = [];
  return { calls, async query(text, values) { calls.push({ text, values }); return { rows: rows.shift() ?? [] }; } };
}

test("journal entry list stays user scoped and supports date/mode filters", async () => {
  const client = clientWith([[row]]);
  const payload = await queryJournalEntries(client, "7", { date: "2026-08-05", mode: "focus" });
  assert.equal(payload.journal_entries[0].id, "4");
  assert.deepEqual(client.calls[0].values, ["7", "2026-08-05", "focus"]);
  assert.match(client.calls[0].text, /user_id = \$1::bigint/);
  assert.match(client.calls[0].text, /ORDER BY entry_date DESC, created_at DESC/);
});

test("journal date summary is distinct, ordered, and bounded to an inclusive range", async () => {
  const client = clientWith([[{ entry_date: "2026-08-05" }, { entry_date: "2026-08-03" }]]);
  assert.deepEqual(await queryJournalEntries(client, "7", {
    from: "2026-08-03", to: "2026-08-09", summary: "dates",
  }), { journal_entry_dates: ["2026-08-05", "2026-08-03"] });
  assert.match(client.calls[0].text, /SELECT DISTINCT entry_date::text/);
});

test("journal filters fail closed for malformed, conflicting, or oversized ranges", async () => {
  const client = clientWith([]);
  for (const input of [
    { date: "not-a-date" }, { date: "2026-08-03", from: "2026-08-03", to: "2026-08-09" },
    { from: "2026-08-03" }, { from: "2026-08-09", to: "2026-08-03" },
    { from: "2025-08-01", to: "2026-08-03" }, { summary: "dates" }, { summary: "entries" }, { mode: "other" },
  ]) await assert.rejects(queryJournalEntries(client, "7", input), JournalEntryFilterError);
  assert.equal(client.calls.length, 0);
});

test("blank optional filters are ignored like Rails present?", async () => {
  const client = clientWith([[row]]);
  await queryJournalEntries(client, "7", { date: "", mode: " ", summary: "" });
  assert.deepEqual(client.calls[0].values, ["7"]);
});

test("journal create validates before SQL and serializes the private entry", async () => {
  const client = clientWith([[row]]);
  const payload = await createJournalEntry(client, "7", {
    entry_date: "2026-08-05", mode: "focus", title: "Plan", body: "One thing",
  });
  assert.equal(payload.journal_entry.body, "One thing");
  assert.deepEqual(client.calls[0].values.slice(0, 2), ["7", "2026-08-05"]);
  await assert.rejects(createJournalEntry(clientWith([]), "7", { entry_date: "2026-08-05", mode: "inner", body: "" }), JournalEntryValidationError);
});

test("journal show, update, and delete never expose another user's id", async () => {
  await assert.rejects(queryJournalEntry(clientWith([[]]), "7", "9"), JournalEntryNotFoundError);
  await assert.rejects(updateJournalEntry(clientWith([[]]), "7", "9", { body: "changed" }), JournalEntryNotFoundError);
  await assert.rejects(deleteJournalEntry(clientWith([[]]), "7", "9"), JournalEntryNotFoundError);
  const updated = clientWith([[{ ...row, mode: "inner", body: "changed" }]]);
  assert.equal((await updateJournalEntry(updated, "7", "4", { mode: "inner", body: "changed" })).journal_entry.mode, "inner");
  assert.match(updated.calls[0].text, /WHERE id = \$1::bigint AND user_id = \$2::bigint/);
  const unchanged = clientWith([[row]]);
  await updateJournalEntry(unchanged, "7", "4", {});
  assert.match(unchanged.calls[0].text, /FROM journal_entries/);
  assert.doesNotMatch(unchanged.calls[0].text, /UPDATE journal_entries/);
});

test("calendar counts group by date and never load bodies", async () => {
  const client = clientWith([[{ entry_date: "2026-08-05", count: 3 }]]);
  await assert.rejects(queryJournalEntries(client, "7", { summary: "counts" }), JournalEntryFilterError);
  const data = await queryJournalEntries(client, "7", { summary: "counts", from: "2026-08-03", to: "2026-08-09" });
  assert.deepEqual(data, { journal_entry_counts: { "2026-08-05": 3 } });
  assert.deepEqual(client.calls[0].values, ["7","2026-08-03","2026-08-09"]);
  assert.match(client.calls[0].text, /user_id = [$]1::bigint.*GROUP BY entry_date/s);
  assert.doesNotMatch(client.calls[0].text, /title|body/);
});
