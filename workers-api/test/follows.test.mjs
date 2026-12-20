import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createFollow, deleteFollow, FollowNotFoundError, FollowPeerNotFoundError, queryFollowNetwork, queryFollowRecommendations, queryFollowRelation, queryFollowSearch, SelfFollowError } from "../src/follows.ts";

test("Follow network scopes both directions and preserves envelopes", async () => {
  const calls = [];
  const client = { async query(text, values) { calls.push({ text, values }); return { rows: [{ id: "2", username: "alpha", public_id: "rn_alpha00001" }] }; } };
  assert.equal((await queryFollowNetwork(client, "1", "following")).following[0].initials, "AL");
  assert.equal((await queryFollowNetwork(client, "1", "followers")).followers[0].id, "2");
  assert.match(calls[0].text, /f\.follower_id = \$1/);
  assert.match(calls[1].text, /f\.followee_id = \$1/);
});

test("Follow recommendations and search exclude viewer and existing follows", async () => {
  const calls = [];
  const client = { async query(text, values) { calls.push({ text, values }); return { rows: [] }; } };
  await queryFollowRecommendations(client, "1");
  await queryFollowSearch(client, "1", "peer_%");
  assert.match(calls[0].text, /NOT EXISTS/);
  assert.match(calls[0].text, /LIMIT 6/);
  assert.deepEqual(calls[1].values, ["1", "peer\\_\\%%"]);
  assert.match(calls[1].text, /ORDER BY u\.created_at ASC LIMIT 20/);
});

test("Follow search rejects short and email inputs without SQL", async () => {
  let calls = 0; const client = { async query() { calls += 1; return { rows: [] }; } };
  assert.deepEqual(await queryFollowSearch(client, "1", "a"), { results: [] });
  assert.deepEqual(await queryFollowSearch(client, "1", "a@example.com"), { results: [] });
  assert.equal(calls, 0);
});

test("Follow relation handles self, following, none, and missing peers", async () => {
  const self = { async query() { return { rows: [{ id: "1", username: "me", public_id: "rn_self000001" }] }; } };
  assert.deepEqual(await queryFollowRelation(self, "1", "Me"), { relation: { status: "self" } });
  const followed = { calls: 0, async query() { this.calls += 1; return this.calls === 1
    ? { rows: [{ id: "2", username: "peer", public_id: "rn_peer000001" }] } : { rows: [{ "?column?": 1 }] }; } };
  assert.equal((await queryFollowRelation(followed, "1", "peer")).relation.status, "following");
  await assert.rejects(queryFollowRelation({ async query() { return { rows: [] }; } }, "1", "missing"), FollowPeerNotFoundError);
});

test("Follow create resolves a peer and upserts idempotently", async () => {
  const calls = []; const client = { async query(text, values) { calls.push({ text, values }); return calls.length === 1
    ? { rows: [{ id: "2", username: "peer", public_id: "rn_peer000001" }] }
    : { rows: [{ id: "9", created_at: new Date("2026-09-19T00:00:00Z") }] }; } };
  const payload = await createFollow(client, "1", { public_id: " RN_PEER000001 " });
  assert.match(calls[1].text, /ON CONFLICT \(follower_id, followee_id\) DO NOTHING/);
  assert.deepEqual(calls[1].values, ["1", "2"]);
  assert.equal(payload.follow.user.username, "peer");
});

test("Follow create reads the existing row when the unique index already has the pair", async () => {
  const calls = [];
  const client = { async query(text, values) {
    calls.push({ text, values });
    if (calls.length === 1) return { rows: [{ id: "2", username: "peer", public_id: "rn_peer000001" }] };
    if (calls.length === 2) return { rows: [] };
    return { rows: [{ id: "9", created_at: new Date("2026-09-19T00:00:00Z") }] };
  } };
  const payload = await createFollow(client, "1", { username: "peer" });
  assert.equal(calls.length, 3);
  assert.match(calls[2].text, /SELECT id::text, created_at FROM follows/);
  assert.equal(payload.follow.id, "9");
});

test("Follow create rejects self and delete scopes both sides", async () => {
  await assert.rejects(createFollow({ async query() { return { rows: [{ id: "1" }] }; } }, "1", { username: "me" }), SelfFollowError);
  const client = { async query(text, values) { assert.match(text, /follower_id = \$1/); assert.deepEqual(values, ["1", "2"]); return { rows: [{ id: "9" }] }; } };
  await deleteFollow(client, "1", "2");
  await assert.rejects(deleteFollow({ async query() { return { rows: [] }; } }, "1", "2"), FollowNotFoundError);
});

test("Hyperdrive reader rethrows missing Follow peers instead of mapping them to 503", async () => {
  const source = await readFile(new URL("../src/projects.ts", import.meta.url), "utf8");
  const start = source.indexOf("export async function withProjectReader");
  const rest = source.slice(start);
  const next = rest.indexOf("\nexport async function", 1);
  const slice = next === -1 ? rest : rest.slice(0, next);
  assert.match(slice, /FollowPeerNotFoundError/);
});

test("Hyperdrive writer rethrows Follow write domain errors instead of mapping them to 503", async () => {
  const source = await readFile(new URL("../src/projects.ts", import.meta.url), "utf8");
  const start = source.indexOf("export async function withProjectWriter");
  const rest = source.slice(start);
  const next = rest.indexOf("\nexport async function", 1);
  const slice = next === -1 ? rest : rest.slice(0, next);
  assert.match(slice, /SelfFollowError/);
  assert.match(slice, /FollowNotFoundError/);
});
