import assert from "node:assert/strict";
import test from "node:test";

import {
  findIdempotentResponse,
  requestFingerprint,
  saveIdempotentResponse,
} from "../src/idempotency.ts";
import { MemoValidationError } from "../src/memos.ts";
import { PostgresProjectReader } from "../src/projects.ts";
import { authzDbUrl, makeAuthzDb, seedUser } from "./helpers/authz-db.mjs";

const DB_READY = Boolean(authzDbUrl());

const MEMO_REQ = (input) => ({
  method: "POST",
  path: "/api/v1/memos",
  fingerprint: requestFingerprint(input),
});
const TASK_REQ = (input) => ({
  method: "POST",
  path: "/api/v1/tasks",
  fingerprint: requestFingerprint(input),
});

async function rowCount(client, table, userId) {
  const { rows } = await client.query(
    `SELECT count(*)::int AS n FROM ${table} WHERE user_id = $1::bigint`,
    [userId],
  );
  return rows[0].n;
}

test("idempotency_keys: save→find roundtrip, same key stored once, other users isolated", { skip: !DB_READY }, async (t) => {
  const { client } = await makeAuthzDb();
  t.after(() => client.release());
  const owner = await seedUser(client, "idem_owner");
  const other = await seedUser(client, "idem_other");

  const record = { key: "contract-key", method: "POST", path: "/api/v1/memos", fingerprint: "fp1", status: 201, body: '{"memo":{"id":1}}' };
  assert.equal(await saveIdempotentResponse(client, owner, record), true);

  const stored = await findIdempotentResponse(client, owner, "contract-key");
  assert.equal(stored.status, 201);
  assert.equal(stored.fingerprint, "fp1");
  assert.equal(stored.body, '{"memo":{"id":1}}');

  // A second write under a fresh key must not create another row.
  assert.equal(await saveIdempotentResponse(client, owner, record), false);
  const { rows } = await client.query(
    "SELECT count(*)::int AS n FROM idempotency_keys WHERE user_id = $1::bigint AND key = 'contract-key'",
    [owner],
  );
  assert.equal(rows[0].n, 1);

  // Another user with the same key value gets their own, independent entry.
  assert.equal(await findIdempotentResponse(client, other, "contract-key"), null);
  assert.equal(await saveIdempotentResponse(client, other, record), true);

  await client.query("DELETE FROM idempotency_keys WHERE user_id = ANY($1::bigint[])", [[owner, other]]);
});

test("idempotent create: identical resend replays, different payload is 409, error is retryable", { skip: !DB_READY }, async (t) => {
  const { client } = await makeAuthzDb();
  t.after(() => client.release());
  const owner = await seedUser(client, "idem_flow");
  const saved = [];
  const writer = new PostgresProjectReader(client, owner, [], undefined, (kind, ids) => saved.push({kind, ids}));
  const input = { memo_text: "outbox memo" };

  const first = await writer.createMemoIdempotent("flow-key", MEMO_REQ(input), input);
  assert.equal(first.status, 201);
  assert.equal(first.headers.get("idempotent-replayed"), null);
  assert.equal(await rowCount(client, "memos", owner), 1);

  // Same key + identical request replays the stored response.
  const replay = await writer.createMemoIdempotent("flow-key", MEMO_REQ(input), input);
  assert.equal(replay.status, 201);
  assert.equal(replay.headers.get("idempotent-replayed"), "true");
  assert.equal(await rowCount(client, "memos", owner), 1);

  assert.deepEqual(saved, [{kind: "memo", ids: [(await first.clone().json()).memo.id]}]);
  const captured = await client.query("SELECT event_name FROM product_events WHERE user_id = $1 AND event_name = 'memo_captured'", [owner]);
  assert.equal(captured.rowCount, 1);

  // Same key + same endpoint but a different payload is rejected.
  const changed = await writer.createMemoIdempotent("flow-key", MEMO_REQ({ memo_text: "different" }), { memo_text: "different" });
  assert.equal(changed.status, 409);
  assert.match(await changed.text(), /idempotency_key_reused/);
  assert.equal(await rowCount(client, "memos", owner), 1);

  // A failed create stores nothing: validation errors stay retryable.
  await assert.rejects(
    writer.createMemoIdempotent("fail-key", MEMO_REQ({ memo_text: "" }), { memo_text: "" }),
    MemoValidationError,
  );
  assert.equal(await findIdempotentResponse(client, owner, "fail-key"), null);
  const recovered = await writer.createMemoIdempotent("fail-key", MEMO_REQ(input), input);
  assert.equal(recovered.status, 201);

  await client.query("DELETE FROM memos WHERE user_id = $1::bigint", [owner]);
  await client.query("DELETE FROM idempotency_keys WHERE user_id = $1::bigint", [owner]);
});

test("idempotent create: the same key on a different endpoint is 409, never a cross-endpoint replay", { skip: !DB_READY }, async (t) => {
  const { client } = await makeAuthzDb();
  t.after(() => client.release());
  const owner = await seedUser(client, "idem_scope");
  const writer = new PostgresProjectReader(client, owner);
  const input = { memo_text: "memo one" };

  assert.equal((await writer.createMemoIdempotent("scope-key", MEMO_REQ(input), input)).status, 201);

  // Reusing the key for a task create must not return the memo's response.
  const task = await writer.createTaskIdempotent("scope-key", TASK_REQ({ title: "task" }), { title: "task" });
  assert.equal(task.status, 409);
  assert.match(await task.text(), /idempotency_key_reused/);
  assert.equal(await rowCount(client, "tasks", owner), 0);
  assert.equal(await rowCount(client, "memos", owner), 1);

  await client.query("DELETE FROM memos WHERE user_id = $1::bigint", [owner]);
  await client.query("DELETE FROM idempotency_keys WHERE user_id = $1::bigint", [owner]);
});

test("idempotent create: two concurrent same-key requests create exactly one memo", { skip: !DB_READY }, async (t) => {
  const { client: c1 } = await makeAuthzDb();
  const { client: c2 } = await makeAuthzDb();
  t.after(() => { c1.release(); c2.release(); });
  const owner = await seedUser(c1, "idem_race");
  const input = { memo_text: "raced memo" };

  const [r1, r2] = await Promise.all([
    new PostgresProjectReader(c1, owner).createMemoIdempotent("race-key", MEMO_REQ(input), input),
    new PostgresProjectReader(c2, owner).createMemoIdempotent("race-key", MEMO_REQ(input), input),
  ]);

  assert.equal(r1.status, 201);
  assert.equal(r2.status, 201);
  // One of them ran the create; the other waited on the advisory lock and replayed.
  const replayed = [r1, r2].filter((r) => r.headers.get("idempotent-replayed") === "true");
  assert.equal(replayed.length, 1);
  assert.equal(await rowCount(c1, "memos", owner), 1);
  const ids = [await r1.clone().json(), await r2.clone().json()].map((b) => b.memo.id);
  assert.equal(ids[0], ids[1]);

  await c1.query("DELETE FROM memos WHERE user_id = $1::bigint", [owner]);
  await c1.query("DELETE FROM idempotency_keys WHERE user_id = $1::bigint", [owner]);
});

test("idempotent create: a failed response save rolls back the created memo", { skip: !DB_READY }, async (t) => {
  const { client } = await makeAuthzDb();
  t.after(() => client.release());
  const owner = await seedUser(client, "idem_rollback");
  const writer = new PostgresProjectReader(client, owner);
  const input = { memo_text: "rollback memo" };

  // An expired row is reclaimed via ON CONFLICT DO UPDATE — a trigger that
  // fails every UPDATE makes the save throw inside the transaction.
  await client.query(
    `INSERT INTO idempotency_keys (user_id, key, method, path, fingerprint, status, body, created_at)
     VALUES ($1::bigint, 'rb-key', 'POST', '/api/v1/memos', 'old-fp', 201, '{}', now() - interval '25 hours')`,
    [owner],
  );
  await client.query(`CREATE OR REPLACE FUNCTION _fail_idem_save() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'injected save failure'; END $$`);
  await client.query(`CREATE TRIGGER _idem_save_fail BEFORE UPDATE ON idempotency_keys
    FOR EACH ROW EXECUTE FUNCTION _fail_idem_save()`);
  t.after(async () => {
    await client.query("DROP TRIGGER IF EXISTS _idem_save_fail ON idempotency_keys");
    await client.query("DROP FUNCTION IF EXISTS _fail_idem_save()");
  });

  await assert.rejects(writer.createMemoIdempotent("rb-key", MEMO_REQ(input), input), /injected save failure/);

  // The memo create must have rolled back with the failed save.
  assert.equal(await rowCount(client, "memos", owner), 0);
  const { rows } = await client.query(
    "SELECT body FROM idempotency_keys WHERE user_id = $1::bigint AND key = 'rb-key'",
    [owner],
  );
  assert.equal(rows[0].body, "{}");

  await client.query("DELETE FROM idempotency_keys WHERE user_id = $1::bigint", [owner]);
});

test("idempotency_keys: an expired row is overwritten even when the new request differs", { skip: !DB_READY }, async (t) => {
  const { client } = await makeAuthzDb();
  t.after(() => client.release());
  const owner = await seedUser(client, "idem_expire");
  const writer = new PostgresProjectReader(client, owner);
  const input = { memo_text: "fresh memo" };

  await client.query(
    `INSERT INTO idempotency_keys (user_id, key, method, path, fingerprint, status, body, created_at)
     VALUES ($1::bigint, 'old-key', 'POST', '/api/v1/memos', 'different-fp', 201, '{}', now() - interval '25 hours')`,
    [owner],
  );

  // TTL expiry reclaims the key: a different payload proceeds instead of 409.
  const res = await writer.createMemoIdempotent("old-key", MEMO_REQ(input), input);
  assert.equal(res.status, 201);
  assert.equal(res.headers.get("idempotent-replayed"), null);
  const stored = await findIdempotentResponse(client, owner, "old-key");
  assert.equal(stored.fingerprint, requestFingerprint(input));
  assert.ok(Date.now() - stored.createdAt.getTime() < 60_000);

  await client.query("DELETE FROM memos WHERE user_id = $1::bigint", [owner]);
  await client.query("DELETE FROM idempotency_keys WHERE user_id = $1::bigint", [owner]);
});

test("journal retry replays the same entry without inserting another row", { skip: !DB_READY }, async t => {
  const { client } = await makeAuthzDb();
  t.after(() => client.release());
  const owner = await seedUser(client, "journal_retry");
  const writer = new PostgresProjectReader(client, owner);
  const create = body => {
    const input = { entry_date: "2026-01-07", mode: "inner", body };
    return writer.createJournalEntryIdempotent("journal-retry", {
      method: "POST", path: "/api/v1/journal_entries", fingerprint: requestFingerprint(input),
    }, input);
  };
  const first = await create("test entry");
  const again = await create("test entry");
  assert.equal(first.status, 201);
  assert.equal(again.headers.get("idempotent-replayed"), "true");
  assert.deepEqual(await first.json(), await again.json());
  assert.equal((await create("changed")).status, 409);
  assert.equal(await rowCount(client, "journal_entries", owner), 1);
  await client.query("DELETE FROM journal_entries WHERE user_id=$1", [owner]);
  await client.query("DELETE FROM idempotency_keys WHERE user_id=$1", [owner]);
});
