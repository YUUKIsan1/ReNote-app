import assert from "node:assert/strict";
import test from "node:test";
import { authzDbUrl, makeAuthzDb, seedUser, seedChannel, seedMemo } from "./helpers/authz-db.mjs";
import {
  ChannelNotFoundError, ChannelOwnerRequiredError, ChannelValidationError, createChannel, joinOpenChannel, leaveChannel,
  queryChannel, queryChannelMembers, queryChannelMemos, queryChannels, queryOpenChannels, updateChannel,
} from "../src/channels.ts";
import { queryFocusSessions } from "../src/focus-sessions.ts";
import { queryMemoShow } from "../src/memos.ts";

const enabled = { skip: !authzDbUrl() };
const page = { page: 1, perPage: 100 };

async function setup(t) {
  const { pool, client: db } = await makeAuthzDb();
  t.after(() => db.release());
  const owner = await seedUser(db, "owner");
  const guest = await seedUser(db, "guest");
  const listed = async (user) => (await queryOpenChannels(db, user, page)).data.map((channel) => channel.slug);
  return { pool, db, owner, guest, listed };
}

test("channels stay invite-only unless the owner opens them, and only owners can change it", enabled, async (t) => {
  const { db, owner, guest, listed } = await setup(t);
  const existing = await seedChannel(db, owner);
  assert.equal((await queryChannel(db, owner, existing.slug)).data.visibility, "invite_only");
  const created = (await createChannel(db, owner, { name: "Default" })).data;
  assert.equal(created.visibility, "invite_only");
  await assert.rejects(createChannel(db, owner, { name: "Bad", visibility: "public" }), ChannelValidationError);
  await assert.rejects(updateChannel(db, owner, created.slug, { visibility: null }), ChannelValidationError);
  for (const slug of [existing.slug, created.slug]) {
    assert.ok(!(await listed(guest)).includes(slug));
    await assert.rejects(joinOpenChannel(db, guest, slug), ChannelNotFoundError);
    await assert.rejects(updateChannel(db, guest, slug, { visibility: "open" }), ChannelNotFoundError);
  }
  const opened = (await createChannel(db, owner, { name: "Opened", visibility: "open" })).data;
  assert.equal(opened.visibility, "open");
  assert.ok((await listed(guest)).includes(opened.slug));
  await joinOpenChannel(db, guest, opened.slug);
  await assert.rejects(updateChannel(db, guest, opened.slug, { visibility: "invite_only" }), (error) => error.constructor.name === "ChannelForbiddenError");
});

test("an open channel shows only its introduction before joining and its contents after", enabled, async (t) => {
  const { db, owner, guest, listed } = await setup(t);
  const { slug, id } = (await createChannel(db, owner, { name: "Open", description: "Together", visibility: "open" })).data;
  const memoId = await seedMemo(db, owner, { text: "members only" });
  await db.query("INSERT INTO memo_channels(memo_id,channel_id,source,created_at,updated_at) VALUES($1,$2,'user',now(),now())", [memoId, id]);

  const before = (await queryOpenChannels(db, guest, page)).data.find((channel) => channel.slug === slug);
  assert.deepEqual(Object.keys(before).sort(), ["color", "description", "member_count", "name", "owner_name", "slug"]);
  assert.equal(before.member_count, 1);
  assert.ok(!(await listed(owner)).includes(slug), "the owner already belongs to it");
  for (const read of [
    () => queryChannel(db, guest, slug), () => queryChannelMembers(db, guest, slug), () => queryChannelMemos(db, guest, slug, page),
    () => queryFocusSessions(db, guest, { channelSlug: slug, includeSummary: false }),
  ]) await assert.rejects(read(), ChannelNotFoundError);
  await assert.rejects(queryMemoShow(db, guest, memoId));

  assert.deepEqual(await joinOpenChannel(db, guest, slug), { channel: { slug, name: "Open" }, already_member: false });
  assert.equal((await joinOpenChannel(db, guest, slug)).already_member, true);
  assert.equal((await joinOpenChannel(db, owner, slug)).already_member, true);
  assert.equal((await queryChannel(db, guest, slug)).data.current_user_role, "member");
  assert.equal((await queryChannel(db, owner, slug)).data.current_user_role, "owner");
  assert.equal((await queryChannelMemos(db, guest, slug, page)).data[0].memo_text, "members only");
  assert.ok(!(await listed(guest)).includes(slug));
});

test("members can leave and rejoin while open; closing keeps members and stops new joins", enabled, async (t) => {
  const { db, owner, guest, listed } = await setup(t);
  const other = await seedUser(db, "other");
  const { slug } = (await createChannel(db, owner, { name: "Open", visibility: "open" })).data;
  await assert.rejects(leaveChannel(db, owner, slug), ChannelOwnerRequiredError);
  await assert.rejects(leaveChannel(db, guest, slug), ChannelNotFoundError);
  await joinOpenChannel(db, guest, slug);
  await leaveChannel(db, guest, slug);
  await assert.rejects(queryChannel(db, guest, slug), ChannelNotFoundError);
  assert.equal((await queryChannelMembers(db, owner, slug)).data.length, 1);
  assert.ok((await listed(guest)).includes(slug));

  await joinOpenChannel(db, guest, slug);
  await updateChannel(db, owner, slug, { visibility: "invite_only" });
  assert.ok((await queryChannels(db, guest, false)).data.some((channel) => channel.slug === slug));
  assert.ok(!(await listed(other)).includes(slug));
  await assert.rejects(joinOpenChannel(db, other, slug), ChannelNotFoundError);
  await leaveChannel(db, guest, slug);
  await assert.rejects(joinOpenChannel(db, guest, slug), ChannelNotFoundError);
});

test("a join that waits for the owner to close the channel is refused", enabled, async (t) => {
  const { pool, db, owner, guest } = await setup(t);
  const { slug, id } = (await createChannel(db, owner, { name: "Race", visibility: "open" })).data;
  const joiner = await pool.connect();
  t.after(() => joiner.release());
  const { rows: [{ pid }] } = await joiner.query("SELECT pg_backend_pid() AS pid");
  await db.query("BEGIN");
  await db.query("UPDATE channels SET visibility='invite_only' WHERE id=$1", [id]);
  const refused = assert.rejects(joinOpenChannel(joiner, guest, slug), ChannelNotFoundError);
  for (let waiting = false; !waiting;) {
    waiting = (await db.query("SELECT cardinality(pg_blocking_pids($1)) > 0 AS waiting", [pid])).rows[0].waiting;
  }
  await db.query("COMMIT");
  await refused;
  const { rows } = await db.query("SELECT user_id::text FROM channel_memberships WHERE channel_id=$1", [id]);
  assert.deepEqual(rows.map((row) => row.user_id), [String(owner)]);
});

test("the open list pages through every channel once", enabled, async (t) => {
  const { db, owner, guest } = await setup(t);
  for (const name of ["One", "Two", "Three"]) await createChannel(db, owner, { name, visibility: "open" });
  const { meta: { total } } = await queryOpenChannels(db, guest, { page: 1, perPage: 2 });
  const slugs = [];
  for (let index = 1; index <= Math.ceil(total / 2); index += 1) {
    slugs.push(...(await queryOpenChannels(db, guest, { page: index, perPage: 2 })).data.map((channel) => channel.slug));
  }
  assert.equal(slugs.length, total);
  assert.equal(new Set(slugs).size, total);
});
