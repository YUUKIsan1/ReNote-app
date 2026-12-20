import assert from "node:assert/strict";
import test from "node:test";
import {
  deleteMemoShare, MemoShareCreateDisabledError, MemoShareNotFoundError,
  queryMemoShares, rejectMemoShareCreation,
} from "../src/memo-shares.ts";

function clientWith(rows) {
  const calls = [];
  return { calls, async query(text, values) { calls.push({ text, values }); return { rows: rows.shift() ?? [] }; } };
}

test("memo shares list is owner-scoped, oldest-first, and Rails-serialized", async () => {
  const client = clientWith([[{ id: 9 }], [{ id: 4, user_id: 8, username: "shared_user", public_id: "rn_abcdefghij" }]]);
  assert.deepEqual(await queryMemoShares(client, "7", "9"), {
    shares: [{ id: "4", user: { id: "8", username: "shared_user", public_id: "rn_abcdefghij", initials: "SH" } }],
  });
  assert.match(client.calls[1].text, /ORDER BY ms\.created_at ASC/);
});

test("memo share creation checks ownership then returns the disabled contract without writing", async () => {
  const client = clientWith([[{ id: 9 }]]);
  await assert.rejects(rejectMemoShareCreation(client, "7", "9"), MemoShareCreateDisabledError);
  assert.equal(client.calls.length, 1);
});

test("memo share delete is scoped by share, memo, and owner", async () => {
  const client = clientWith([[{ id: 4 }]]);
  await deleteMemoShare(client, "7", "9", "4");
  assert.deepEqual(client.calls[0].values, ["4", "9", "7"]);
  assert.match(client.calls[0].text, /m\.user_id = \$3::bigint/);
});

test("memo share routes hide missing or foreign records behind 404", async () => {
  await assert.rejects(queryMemoShares(clientWith([[]]), "7", "9"), MemoShareNotFoundError);
  await assert.rejects(deleteMemoShare(clientWith([[]]), "7", "9", "4"), MemoShareNotFoundError);
});
