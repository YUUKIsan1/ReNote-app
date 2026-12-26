import assert from "node:assert/strict";
import test from "node:test";
import { authzDbUrl, makeAuthzDb, seedUser, seedChannel, seedMemo, seedTask, authzInitOnce } from "./helpers/authz-db.mjs";
import {
  ChannelNotFoundError, ChannelOwnerRequiredError, ChannelValidationError, createChannel, joinOpenChannel, leaveChannel,
  queryChannelFocusLogs, hideChannelFocusLog, removeChannelMember, deleteChannel,
  queryChannel, queryChannelMembers, queryChannelMemos, queryChannels, queryOpenChannels, updateChannel,
} from "../src/channels.ts";
import { readFileSync } from "node:fs";
import { deleteAccount } from "../src/account-writes.ts";
import { createFocusSession, transitionFocusSession, FocusSessionNotFoundError, queryFocusSessions } from "../src/focus-sessions.ts";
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

test("focus logs require current membership and only the author can hide a finished session", enabled, async (t) => {
  const { db, owner, guest } = await setup(t);
  const { slug, id } = (await createChannel(db, owner, { name: "Study" })).data;
  const activity = (user) => queryFocusSessions(db, user, { channelSlug: slug, includeSummary: false });
  const logs = async (user) => (await queryChannelFocusLogs(db, user, slug)).data;
  const start = async () => (await createFocusSession(db, guest, {
    channel_id: id, planned_seconds: 300, intention: "  Read  ", task_id: task,
  })).data.id;
  const task = await seedTask(db, guest, { title: "Private task" });
  for (const visibility of ["invite_only", "open"]) {
    await updateChannel(db, owner, slug, { visibility });
    for (const read of [start, () => activity(guest), () => logs(guest)]) await assert.rejects(read(), ChannelNotFoundError);
  }
  await joinOpenChannel(db, guest, slug);
  const short = await start();
  assert.equal((await activity(guest)).active_session.intention, "Read");
  const members = (await activity(owner)).active_members;
  assert.equal(members[0].intention, "Read");
  assert.equal(members[0].task, null);
  assert.doesNotMatch(JSON.stringify(members), /Private task/);
  await db.query("UPDATE focus_sessions SET started_at=now()-interval '2 minutes' WHERE id=$1", [short]);
  await transitionFocusSession(db, guest, short, "complete");
  assert.deepEqual(await logs(owner), []);
  await assert.rejects(hideChannelFocusLog(db, guest, slug, short), ChannelNotFoundError);

  const full = await start();
  await db.query("UPDATE focus_sessions SET started_at=now()-interval '6 minutes' WHERE id=$1", [full]);
  await transitionFocusSession(db, guest, full, "complete", "Done");
  await transitionFocusSession(db, guest, full, "complete", "Changed");
  const result = await logs(owner);
  assert.equal(result.length, 1);
  assert.equal(result[0].id, full);
  assert.equal(result[0].completion_note, "Done");
  assert.equal(result[0].can_delete, false);
  assert.deepEqual(Object.keys(result[0].user).sort(), ["display_name", "initials"]);
  assert.equal((await logs(guest))[0].can_delete, true);
  await assert.rejects(hideChannelFocusLog(db, owner, slug, full), ChannelNotFoundError);

  const active = await start();
  await leaveChannel(db, guest, slug);
  assert.deepEqual(await logs(owner), []);
  assert.deepEqual((await activity(owner)).active_members, []);
  await assert.rejects(logs(guest), ChannelNotFoundError);
  await assert.rejects(hideChannelFocusLog(db, guest, slug, full), ChannelNotFoundError);
  await assert.rejects(transitionFocusSession(db, guest, active, "complete", "No access"), FocusSessionNotFoundError);
  assert.equal((await transitionFocusSession(db, guest, active, "complete")).data.channel, null);
  await joinOpenChannel(db, guest, slug);
  await removeChannelMember(db, owner, slug, guest);
  assert.deepEqual(await logs(owner), []);
  await joinOpenChannel(db, guest, slug);
  const summary = async () => (await queryFocusSessions(db, guest, { includeSummary: true })).summary;
  const before = await summary();
  await hideChannelFocusLog(db, guest, slug, full);
  assert.deepEqual(await logs(owner), []);
  await assert.rejects(hideChannelFocusLog(db, guest, slug, full), ChannelNotFoundError);
  assert.deepEqual(await summary(), before);
  assert.equal((await db.query("SELECT duration_seconds FROM focus_sessions WHERE id=$1", [full])).rows[0].duration_seconds, 300);
});

test("focus timeline limits newest rows and follows account and channel deletion", enabled, async (t) => {
  const { db, owner, guest } = await setup(t);
  await authzInitOnce(db, "public._sharing_lifecycle", readFileSync(new URL("../sql/product-events-lifecycle-production.sql", import.meta.url), "utf8"));
  const { id, slug } = (await createChannel(db, owner, { name: "Room", visibility: "open" })).data;
  await joinOpenChannel(db, guest, slug);
  for (const user of [owner, guest]) {
    await db.query(`INSERT INTO focus_sessions (user_id,channel_id,status,started_at,ended_at,planned_seconds,duration_seconds,created_at,updated_at)
      SELECT $1,$2,'completed',now()-interval '1 day',now()-n*interval '1 minute',300,300,now(),now()
      FROM generate_series(1,51) n`, [user,id]);
  }
  const logs = (await queryChannelFocusLogs(db, owner, slug)).data;
  assert.equal(logs.length, 50);
  assert.ok(logs[0].ended_at > logs[49].ended_at);
  const user = (await db.query("SELECT supabase_id,email FROM users WHERE id=$1", [guest])).rows[0];
  await deleteAccount(db, user.supabase_id, user.email);
  assert.equal((await db.query("SELECT id FROM focus_sessions WHERE user_id=$1", [guest])).rowCount, 0);
  await deleteChannel(db, owner, slug);
  await assert.rejects(queryChannelFocusLogs(db, owner, slug), ChannelNotFoundError);
  assert.equal((await db.query("SELECT id FROM focus_sessions WHERE channel_id=$1", [id])).rowCount, 0);
});
