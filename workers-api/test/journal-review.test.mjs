import assert from "node:assert/strict";
import test from "node:test";
import { reviewRange } from "../src/journal-review.ts";
import { JournalEntryFilterError } from "../src/journal-entries.ts";

test("journal review defaults to Tokyo today, handles leap months and rejects invalid or future periods", () => {
  const range = (query, now = "2024-12-29T15:00:00Z") => reviewRange(new URLSearchParams(query), new Date(now));
  assert.equal(range("").from, "2024-12-30");
  assert.equal(range("").to, "2025-01-05");
  assert.equal(range("", "2024-12-29T14:59:59Z").from, "2024-12-23");
  assert.equal(range("period=month&anchor=2024-02-15").days.length, 29);
  assert.equal(range("period=month&anchor=2024-12-31").from, "2024-12-01");
  for (const query of ["period=", "period=year", "period=month&period=week", "anchor=", "anchor=2024-02-30",
    "anchor=2024-1-01", "anchor=2025-01-06", "anchor=2025-01-01&period=month"]) {
    assert.throws(() => range(query), JournalEntryFilterError);
  }
});
