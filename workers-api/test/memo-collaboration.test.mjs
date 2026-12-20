import assert from "node:assert/strict";
import test from "node:test";
import {
  addMemoChannels, createMemoComment, deleteMemoChannel, listMemoComments,
  MemoCollaborationNotFoundError, MemoCommentValidationError,
} from "../src/memo-collaboration.ts";

function clientWith(rows) {
  const calls = [];
  return { calls, async query(text, values) { calls.push({ text, values }); return { rows: rows.shift() ?? [] }; } };
}

test("memo Channel assignment owner-scopes the memo and filters to accessible Channels", async () => {
  const client = clientWith([[{ id: 9 }], [{ id: 3, memo_id: 9, channel_id: 2, source: "ai_approved", confidence: 0.8 }]]);
  assert.deepEqual(await addMemoChannels(client, "7", "9", ["2", "99"]), {
    data: [{ id: 3, memo_id: "9", channel_id: 2, source: "ai_approved", confidence: 0.8 }],
  });
  assert.match(client.calls[1].text, /channel_memberships/);
  assert.deepEqual(client.calls[1].values, ["9", "7", ["2", "99"]]);
});

test("memo Channel removal is scoped by memo owner and channel id", async () => {
  const client = clientWith([[{ id: 3 }]]);
  await deleteMemoChannel(client, "7", "9", "2");
  assert.deepEqual(client.calls[0].values, ["9", "2", "7"]);
  await assert.rejects(deleteMemoChannel(clientWith([[]]), "7", "9", "2"), MemoCollaborationNotFoundError);
});

test("memo Channel assignment serializes numeric ids like Rails", async () => {
  const client = clientWith([[{ id: 9 }], [{ id: "3", memo_id: 9, channel_id: "2", source: "user", confidence: null }]]);
  assert.deepEqual(await addMemoChannels(client, "7", "9", ["2"]), {
    data: [{ id: 3, memo_id: "9", channel_id: 2, source: "user", confidence: null }],
  });
});

test("memo comments are readable only by owner or direct share recipients", async () => {
  const client = clientWith([[{ id: 9 }], [{ id: 4, body: "hello", created_at: "2026-09-18T00:00:00.000Z", author_id: 8, username: "shared_user", public_id: "rn_abcdefghij" }]]);
  assert.deepEqual(await listMemoComments(client, "7", "9"), { comments: [{
    id: "4", body: "hello", created_at: "2026-09-18T00:00:00.000Z",
    author: { id: "8", username: "shared_user", public_id: "rn_abcdefghij", initials: "SH" },
  }] });
  assert.match(client.calls[0].text, /memo_shares/);
});

test("memo comment creation trims and validates before writing", async () => {
  await assert.rejects(createMemoComment(clientWith([]), "7", "9", "   "), MemoCommentValidationError);
  const client = clientWith([[{ id: 9 }], [{ id: 5, body: "hello", created_at: "2026-09-18T00:00:00.000Z", author_id: 7, username: "owner", public_id: "rn_abcdefghij" }]]);
  const result = await createMemoComment(client, "7", "9", " hello ");
  assert.equal(result.comment.body, "hello");
  assert.deepEqual(client.calls[1].values, ["9", "7", "hello"]);
});
