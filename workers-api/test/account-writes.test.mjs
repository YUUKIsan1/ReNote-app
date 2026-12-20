import assert from "node:assert/strict";
import test from "node:test";
import { deleteAccount, markWithdrawalStarted, WithdrawalInProgressError } from "../src/account-writes.ts";

function clientFor(userRows = [{ id: "7" }], failOn) {
  const calls = [];
  return {
    calls,
    async query(text, values) {
      calls.push({ text, values });
      if (failOn && text.includes(failOn)) throw new Error("delete failed");
      if (text.includes("INSERT INTO withdrawal_storage_cleanups")) return { rows: [{ attempt_id: values[1] }] };
      if (text.includes("FROM users") && text.includes("FOR UPDATE")) return { rows: userRows };
      return { rows: [] };
    },
  };
}

test("account deletion is scoped by authenticated subject and commits after deleting the user", async () => {
  const client = clientFor();
  assert.equal(await deleteAccount(client, "2f1cc6e1-8f0b-4db9-929f-511e157fe821", "ren@example.com"), true);
  const texts = client.calls.map(({ text }) => text);
  assert.equal(texts[0], "BEGIN");
  // The advisory lock must be held before the tombstone and the deletes so a
  // concurrent provision for the same subject cannot interleave.
  assert.match(texts[1], /pg_advisory_xact_lock/);
  assert.deepEqual(client.calls[1].values, ["account:2f1cc6e1-8f0b-4db9-929f-511e157fe821"]);
  assert.match(texts[2], /INSERT INTO withdrawn_users/);
  // The tombstone keeps the email so a re-login under a fresh auth.users id
  // is detected and routed to the rejoin screen.
  assert.deepEqual(client.calls[2].values, ["2f1cc6e1-8f0b-4db9-929f-511e157fe821", "ren@example.com"]);
  assert.ok(texts.indexOf("COMMIT") > texts.findIndex((text) => text.startsWith("DELETE FROM users")));
  assert.match(client.calls.at(-2).text, /^DELETE FROM users/);
  assert.equal(client.calls.some(({ text }) => text.includes("project_status_option_id IN (SELECT id FROM project_status_options")), true);
  assert.deepEqual(client.calls.at(-2).values, ["7"]);
  assert.equal(client.calls.at(-1).text, "COMMIT");
});

test("account deletion removes push subscriptions before the user and never touches ai_* remnants", async () => {
  const client = clientFor();
  await deleteAccount(client, "2f1cc6e1-8f0b-4db9-929f-511e157fe821");

  const texts = client.calls.map(({ text }) => text);
  // push_subscriptions.user_id has a foreign key; skipping it aborts the whole delete with 23503.
  const pushIndex = texts.findIndex((text) => text.startsWith("DELETE FROM push_subscriptions"));
  assert.notEqual(pushIndex, -1);
  assert.ok(pushIndex < texts.findIndex((text) => text.startsWith("DELETE FROM users")));
  // product_events rows are deleted through the SECURITY DEFINER function so
  // the writer role stays append-only on the table.
  assert.equal(texts.some((text) => text.includes("delete_product_events_for_user")), true);
  assert.equal(texts.some((text) => /product_events SET/.test(text)), false);
  // The ai_* foreign keys are ON DELETE CASCADE after the compatibility
  // migration, so the delete path must not depend on them.
  assert.equal(texts.some((text) => /ai_/.test(text)), false);
});

test("account deletion is idempotent and still tombstones when the ReNote user is already absent", async () => {
  const client = clientFor([]);
  assert.equal(await deleteAccount(client, "2f1cc6e1-8f0b-4db9-929f-511e157fe821"), false);
  const texts = client.calls.map(({ text }) => text);
  assert.equal(texts[0], "BEGIN");
  assert.match(texts[1], /pg_advisory_xact_lock/);
  assert.match(texts[2], /INSERT INTO withdrawn_users/);
  assert.equal(texts[3], "SELECT id::text FROM users WHERE supabase_id = $1::uuid LIMIT 1 FOR UPDATE");
  assert.equal(texts[4], "COMMIT");
});

test("account deletion rolls back the whole transaction after a dependent delete fails", async () => {
  const client = clientFor([{ id: "7" }], "DELETE FROM notifications");
  await assert.rejects(deleteAccount(client, "2f1cc6e1-8f0b-4db9-929f-511e157fe821"), /delete failed/);
  assert.equal(client.calls.at(-1).text, "ROLLBACK");
  assert.equal(client.calls.some(({ text }) => text === "COMMIT"), false);
  assert.equal(client.calls.some(({ text }) => text.startsWith("DELETE FROM users")), false);
});

test("withdrawal start takes the Storage upload lock before recording, in its own transaction", async () => {
  const client = clientFor();
  await markWithdrawalStarted(client, "2f1cc6e1-8f0b-4db9-929f-511e157fe821");
  const texts = client.calls.map(({ text }) => text);
  assert.equal(texts[0], "BEGIN");
  assert.match(texts[1], /pg_advisory_xact_lock\(hashtextextended/);
  assert.deepEqual(client.calls[1].values, ["storage-upload:2f1cc6e1-8f0b-4db9-929f-511e157fe821"]);
  assert.match(texts[2], /INSERT INTO withdrawal_storage_cleanups[\s\S]*ON CONFLICT \(supabase_id\) DO UPDATE[\s\S]*lease_until < clock_timestamp\(\)/);
  assert.equal(texts[3], "COMMIT");
});

test("the DB delete with an attempt id locks and checks the withdrawal record first, and stops without deleting if it is not owned", async () => {
  const calls = [];
  const client = {
    async query(text, values) {
      calls.push(text);
      if (text.includes("FROM withdrawal_storage_cleanups") && text.includes("FOR UPDATE")) return { rows: [] };
      return { rows: [{ id: "7" }] };
    },
  };
  await assert.rejects(deleteAccount(client, "2f1cc6e1-8f0b-4db9-929f-511e157fe821", null, "00000000-0000-4000-8000-000000000001"), WithdrawalInProgressError);
  assert.equal(calls[0], "BEGIN");
  assert.match(calls[1], /FOR UPDATE/);
  assert.equal(calls.at(-1), "ROLLBACK");
  assert.equal(calls.some((t) => /INSERT INTO withdrawn_users|DELETE FROM/.test(t)), false);
});
