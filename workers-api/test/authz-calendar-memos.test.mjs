import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { authzDbUrl, authzInitOnce, makeAuthzDb, seedUser, seedCalendarList, seedCalendarEvent, seedProject, seedTask, seedChannel } from "./helpers/authz-db.mjs";
import { calendarMemos } from "../src/calendar-memos.ts";
import { queryCalendar, deleteCalendarList } from "../src/calendar.ts";
import { shareCalendar } from "../src/calendar-sharing.ts";
import { deleteAccount } from "../src/account-writes.ts";
import { queryMemos, queryMemoShow, updateMemo, deleteMemo, delegateMemo, MemoNotFoundError } from "../src/memos.ts";
import { addMemoChannels, createMemoComment, listMemoComments, MemoCollaborationNotFoundError } from "../src/memo-collaboration.ts";
import { queryChannelMemos } from "../src/channels.ts";
import { queryBotTasks, queryBotResumeCards } from "../src/bot-reads.ts";
import { queryMemoShares, MemoShareNotFoundError } from "../src/memo-shares.ts";

const enabled = { skip: !authzDbUrl() };
const denied = e => e.status === 404;
const input = { memo_text: "fixture" };
async function setup(t) {
  const { pool, client: c } = await makeAuthzDb();
  t.after(() => c.release());
  await authzInitOnce(c, "public._sharing_lifecycle", readFileSync(new URL("../sql/product-events-lifecycle-production.sql", import.meta.url), "utf8"));
  const owner = await seedUser(c, "owner"), member = await seedUser(c, "member");
  const participant = await seedUser(c, "guest"), follower = await seedUser(c, "follower");
  const id = await seedCalendarList(c, owner);
  const eventId = await seedCalendarEvent(c, owner, id);
  await c.query("INSERT INTO calendar_list_memberships(calendar_list_id,user_id) VALUES($1,$2)", [id, member]);
  await c.query("INSERT INTO calendar_event_participants(calendar_event_id,user_id,created_at,updated_at) VALUES($1,$2,now(),now())", [eventId, participant]);
  await c.query("INSERT INTO follows(follower_id,followee_id,created_at,updated_at) VALUES($1,$2,now(),now())", [follower, owner]);
  await c.query("UPDATE calendar_events SET visibility='busy' WHERE id=$1", [eventId]);
  return { c, pool, owner, member, participant, follower, list: { kind: "lists", id }, event: { kind: "events", id: eventId } };
}

test("calendar memos follow detail access and cannot escape through general memo features", enabled, async t => {
  const { c, owner, member, participant, follower, list, event } = await setup(t);
  const range = { startAt: "2026-10-01", endAt: "2026-11-01" };
  assert.ok(!(await queryCalendar(c, follower, range)).events[0].memos_enabled);
  assert.ok((await queryCalendar(c, participant, range)).events[0].memos_enabled);
  assert.ok((await queryCalendar(c, member, range)).lists.find(l => l.id === list.id).memos_enabled);
  const project_id = await seedProject(c, member);
  for (const target of [list, event]) {
    for (const who of target === list ? [participant, follower] : [follower]) {
      await assert.rejects(calendarMemos(c, who, target), denied);
      await assert.rejects(calendarMemos(c, who, target, input), denied);
    }
    assert.deepEqual(await calendarMemos(c, member, target), { memos: [] });
    await calendarMemos(c, owner, target, input);
    const { memo } = await calendarMemos(c, member, target, input);
    if (target === event) {
      assert.equal((await calendarMemos(c, participant, event)).memos.length, 2);
      await calendarMemos(c, participant, event, input);
    }
    const { memos } = await calendarMemos(c, owner, target);
    assert.equal(memos.filter(m => m.can_edit).length, 1);
    assert.ok(memos.some(m => m.id === memo.id && !m.can_edit && m.author.username));
    assert.ok(!(await queryMemos(c, owner, {})).memos.some(m => m.id === memo.id));
    await assert.rejects(queryMemoShow(c, owner, memo.id), MemoNotFoundError);
    await assert.rejects(updateMemo(c, owner, memo.id, input), MemoNotFoundError);
    await assert.rejects(deleteMemo(c, owner, memo.id), MemoNotFoundError);
    await assert.rejects(updateMemo(c, member, memo.id, { ...input, project_id }), MemoNotFoundError);
    await assert.rejects(updateMemo(c, member, memo.id, { ...input, calendar_event_id: null }), MemoNotFoundError);
    await assert.rejects(delegateMemo(c, member, memo.id), MemoNotFoundError);
    await assert.rejects(addMemoChannels(c, member, memo.id, []), MemoCollaborationNotFoundError);
    await assert.rejects(createMemoComment(c, member, memo.id, "no"), MemoCollaborationNotFoundError);
    await assert.rejects(listMemoComments(c, member, memo.id), MemoCollaborationNotFoundError);
    await assert.rejects(queryMemoShares(c, member, memo.id), MemoShareNotFoundError);
    const edited = await updateMemo(c, member, memo.id, { memo_text: "edited" });
    assert.equal(edited.memo.can_comment, false);
    assert.equal((await calendarMemos(c, owner, target)).memos.find(m => m.id === memo.id).memo_text, "edited");
    await deleteMemo(c, member, memo.id);
    assert.ok(!(await calendarMemos(c, owner, target)).memos.some(m => m.id === memo.id));
  }
  await assert.rejects(c.query("UPDATE memos SET calendar_event_id=$2 WHERE calendar_list_id=$1", [list.id, event.id]), { code: "23514" });
});

test("calendar memo writes recheck membership after waiting and follow event moves", enabled, async t => {
  const { c, pool, owner, member, list, event } = await setup(t);
  const mine = { kind: "events", id: await seedCalendarEvent(c, member, list.id) };
  await calendarMemos(c, owner, mine, input);
  const second = await pool.connect();
  t.after(() => second.release());
  await c.query("BEGIN");
  try {
    await c.query("SELECT id FROM calendar_lists WHERE id=$1 FOR UPDATE", [list.id]);
    const waiting = assert.rejects(calendarMemos(second, member, event, input), denied);
    for (let i = 0; i < 100; i++) {
      if ((await c.query("SELECT cardinality(pg_blocking_pids($1)) AS n", [second.processID])).rows[0].n) break;
      assert.ok(i < 99, "write must wait for list lock");
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    await c.query("DELETE FROM calendar_list_memberships WHERE calendar_list_id=$1", [list.id]);
    await c.query("COMMIT");
    await waiting;
  } finally { await c.query("ROLLBACK"); }
  await c.query("INSERT INTO calendar_list_memberships(calendar_list_id,user_id) VALUES($1,$2)", [list.id, member]);
  await shareCalendar(c, member, { action: "remove", id: list.id, userId: member });
  for (const target of [list, event]) {
    await assert.rejects(calendarMemos(c, member, target), denied);
    await assert.rejects(calendarMemos(c, member, target, input), denied);
  }
  await assert.rejects(calendarMemos(c, owner, mine), denied);
  assert.equal((await calendarMemos(c, member, mine)).memos.length, 1);
});

test("list deletion moves each author's label notes with their events", enabled, async t => {
  const { c, owner, member, list } = await setup(t);
  await seedCalendarEvent(c, member, list.id);
  for (const who of [owner, member]) await calendarMemos(c, who, list, input);
  await deleteCalendarList(c, owner, list.id);
  const { rows } = await c.query(`SELECT m.memo_text FROM memos m JOIN calendar_lists l ON l.id=m.calendar_list_id
    JOIN calendar_events e ON e.calendar_list_id=l.id WHERE l.user_id=m.user_id AND e.user_id=m.user_id AND m.user_id IN ($1,$2)`, [owner,member]);
  assert.deepEqual(rows, [input, input]);
});

test("withdrawal keeps other authors' notes as personal memos", enabled, async t => {
  const { c, owner, member, list, event } = await setup(t);
  for (const target of [list, event]) {
    await calendarMemos(c, owner, target, input);
    await calendarMemos(c, member, target, input);
  }
  const { rows: [user] } = await c.query("SELECT supabase_id FROM users WHERE id=$1", [owner]);
  await deleteAccount(c, user.supabase_id);
  assert.equal((await queryMemos(c, owner, {})).memos.length, 0);
  const { memos } = await queryMemos(c, member, {});
  assert.equal(memos.length, 2);
  assert.ok(memos.every(m => m.can_comment && m.memo_text === input.memo_text));
});

test("stale shares and channel links cannot reveal a calendar note and Bot reads omit its text", enabled, async t => {
  const { c, owner, follower, event } = await setup(t);
  const projectId = await seedProject(c, owner);
  await seedTask(c, owner, { projectId });
  const channel = await seedChannel(c, owner, { memberIds: [follower] });
  const { memo } = await calendarMemos(c, owner, event, { memo_text: "calendar-fixture-marker" });
  // Even a stale link outside the supported API must not grant visibility.
  await c.query("INSERT INTO memo_shares(memo_id,user_id,created_at,updated_at) VALUES($1,$2,now(),now())", [memo.id, follower]);
  await c.query("INSERT INTO memo_channels(memo_id,channel_id,source,created_at,updated_at) VALUES($1,$2,'user',now(),now())", [memo.id, channel.id]);
  assert.deepEqual((await queryMemos(c, follower, {})).memos, []);
  await assert.rejects(queryMemoShow(c, follower, memo.id), MemoNotFoundError);
  const result = await queryChannelMemos(c, follower, channel.slug, { page: 1, perPage: 10 });
  assert.equal(result.meta.total, 0);
  assert.deepEqual(result.data, []);
  const bot = { kind: "bot", userId: owner, scopes: ["tasks:read", "resume:read"] };
  const tasks = await queryBotTasks(c, bot, { limit: 20 });
  const cards = await queryBotResumeCards(c, bot);
  assert.doesNotMatch(JSON.stringify([tasks, cards]), /calendar-fixture-marker|memo_text/);
});
