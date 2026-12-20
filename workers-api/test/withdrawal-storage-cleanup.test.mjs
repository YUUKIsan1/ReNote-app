import assert from "node:assert/strict";
import test from "node:test";
import { runWithdrawalStorageCleanup, scheduleWithdrawalStorageCleanup } from "../src/withdrawal-storage-cleanup.ts";
import { StorageCleanupError } from "../src/account-storage.ts";

const A = "2f1cc6e1-8f0b-4db9-929f-511e157fe821";
const NOW = new Date("2026-10-15T06:00:00Z");

// 退会済み（withdrawn_users あり）で開始記録が残った subject だけを返す DB。
function db(marks, withdrawn) {
  const table = new Map(marks.map((subject) => [subject, { attempts: 0 }]));
  return {
    table,
    calls: [],
    async query(text, values) {
      this.calls.push(text);
      if (text.includes("SELECT")) {
        assert.match(text, /withdrawn_users/);
        return { rows: [...table.keys()].filter((s) => withdrawn.has(s)).map((subject) => ({ subject })) };
      }
      if (text.startsWith("DELETE")) { table.delete(values[0]); return { rows: [] }; }
      if (text.startsWith("UPDATE")) { table.get(values[0]).attempts += 1; return { rows: [] }; }
      throw new Error(text);
    },
  };
}

test("the scheduled retry finishes Storage → auth for a withdrawn subject and then drops the mark", async () => {
  const client = db([A], new Set([A]));
  const order = [];
  const result = await runWithdrawalStorageCleanup(client, {}, NOW,
    async () => { order.push("storage"); }, async () => { order.push("auth"); });
  assert.deepEqual(result, { finished: 1, failed: 0 });
  assert.deepEqual(order, ["storage", "auth"]);
  assert.equal(client.table.has(A), false);
});

test("a failure keeps the mark (uploads stay blocked) and the next run retries", async () => {
  const client = db([A], new Set([A]));
  let authUp = false;
  const removeAuth = async () => { if (!authUp) throw new Error("auth 500"); };
  assert.deepEqual(await runWithdrawalStorageCleanup(client, {}, NOW, async () => 0, removeAuth), { finished: 0, failed: 1 });
  assert.equal(client.table.get(A).attempts, 1);
  const storageDown = async () => { throw new StorageCleanupError("down"); };
  assert.deepEqual(await runWithdrawalStorageCleanup(client, {}, NOW, storageDown, removeAuth), { finished: 0, failed: 1 });
  authUp = true;
  assert.deepEqual(await runWithdrawalStorageCleanup(client, {}, NOW, async () => 0, removeAuth), { finished: 1, failed: 0 });
  assert.equal(client.table.has(A), false);
});

test("a withdrawal stopped before the DB delete is left alone (the account remains; the user retries from the screen)", async () => {
  const client = db([A], new Set());
  let called = false;
  const result = await runWithdrawalStorageCleanup(client, {}, NOW, async () => { called = true; }, async () => { called = true; });
  assert.deepEqual(result, { finished: 0, failed: 0 });
  assert.equal(called, false);
  assert.ok(client.table.has(A));
});

test("the scheduled hook never throws out of the cron", async () => {
  let waited;
  scheduleWithdrawalStorageCleanup({ scheduledTime: NOW.getTime() }, {}, { waitUntil: (p) => { waited = p; } },
    async () => { throw new Error("db down"); });
  await waited;
});
