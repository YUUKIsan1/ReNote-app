import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { authzDbUrl, authzInitOnce, makeAuthzDb, seedUser, seedCalendarList } from "./helpers/authz-db.mjs";
import { shareCalendar, CalendarSharingError } from "../src/calendar-sharing.ts";
import { queryCalendar, updateCalendarList, deleteCalendarList, CalendarListNotFoundError } from "../src/calendar.ts";
import { createCalendarEvent, updateCalendarEvent, CalendarEventNotFoundError } from "../src/calendar-event-writes.ts";
import { deleteAccount } from "../src/account-writes.ts";

const enabled = { skip: !authzDbUrl() };
const range = { startAt: "2026-10-01", endAt: "2026-11-01" };
const event = (id, title) => ({ calendar_list_id: id, title, description: "detail",
  start_at: "2026-10-09T09:00:00Z", end_at: "2026-10-09T10:00:00Z" });
const denied = e => e instanceof CalendarSharingError && e.status === 404;
const full = e => e instanceof CalendarSharingError && e.status === 409 && e.message === "無料で共有できるのは2人までです";
async function setup(t) {
  const { pool, client: c } = await makeAuthzDb();
  t.after(() => c.release());
  await authzInitOnce(c, "public._sharing_lifecycle", readFileSync(new URL("../sql/product-events-lifecycle-production.sql", import.meta.url), "utf8"));
  const owner = await seedUser(c, "label_owner"), peer = await seedUser(c, "peer"), other = await seedUser(c, "other");
  const id = await seedCalendarList(c, owner);
  const act = (who, action, args = {}) => shareCalendar(c, who, { action, id, ...args });
  const { invite: { token } } = await act(owner, "create");
  const join = who => act(who, "join", { token });
  return { c, pool, owner, peer, other, id, act, token, join };
}

test("calendar invite management, simultaneous joins, revocation and repeat joins", enabled, async t => {
  const { c, pool, owner, peer, other, id, act, token, join } = await setup(t);
  assert.equal((await act(owner, "invite")).invite.token, token);
  assert.equal((await act(peer, "preview", { token })).name, "Main");
  assert.equal((await join(owner)).already_member, true);
  await assert.rejects(act(other, "members"), denied);
  await assert.rejects(act(other, "remove", { userId: peer }), denied);
  await assert.rejects(act(other, "preview", { token: "not-valid" }), denied);
  const second = await pool.connect();
  t.after(() => second.release());
  const results = await Promise.allSettled([join(peer), shareCalendar(second, other, { action: "join", token })]);
  assert.equal(results.filter(r => r.status === "fulfilled").length, 1);
  assert.ok(full(results.find(r => r.status === "rejected").reason));
  const member = results[0].status === "fulfilled" ? peer : other;
  assert.equal((await join(member)).already_member, true);
  assert.equal((await act(owner, "members")).members.length, 2);
  await assert.rejects(act(owner, "create"), full);
  for (const who of [peer, other]) {
    for (const action of ["invite", "create", "revoke"]) await assert.rejects(act(who, action), denied);
    await assert.rejects(act(who, "remove", { userId: owner }), denied);
  }
  await act(owner, "revoke");
  await assert.rejects(join(member), denied);
  assert.equal((await c.query("SELECT * FROM calendar_list_memberships WHERE calendar_list_id=$1", [id])).rowCount, 1);
});

test("both authors see details once, participant and busy scopes stay independent, writes stay scoped", enabled, async t => {
  const { c, owner, peer, other, id, join, act, token } = await setup(t);
  await join(peer);
  const local = await seedCalendarList(c, peer);
  const foreign = await seedCalendarList(c, other);
  await c.query("INSERT INTO follows(follower_id,followee_id,created_at,updated_at) VALUES($1,$3,now(),now()),($2,$3,now(),now())", [peer, other, owner]);
  const own = (await createCalendarEvent(c, owner, { ...event(id, "busy"), visibility: "busy" })).event.id;
  await createCalendarEvent(c, owner, { ...event(id, "invited"), participant_user_ids: [peer] });
  const mine = (await createCalendarEvent(c, peer, event(id, "private"))).event.id;
  for (const [who, role] of [[owner, "owner"], [peer, "member"]]) {
    const data = await queryCalendar(c, who, range);
    const list = data.lists.find(l => l.id === id);
    assert.equal(list.role, role);
    assert.equal(list.shared, true);
    assert.deepEqual(data.events.map(e => e.title).sort(), ["busy", "invited", "private"]);
    for (const e of data.events) {
      assert.equal(e.description, "detail");
      assert.equal(e.can_edit, e.owner.id === who);
    }
  }
  const outsider = await queryCalendar(c, other, range);
  assert.ok(!outsider.lists.some(l => l.id === id));
  assert.deepEqual(outsider.events.map(e => e.title), ["予定あり"]);
  await assert.rejects(createCalendarEvent(c, other, event(id, "no")), CalendarEventNotFoundError);
  await assert.rejects(updateCalendarEvent(c, peer, own, event(id, "no")), CalendarEventNotFoundError);
  await assert.rejects(updateCalendarEvent(c, owner, mine, event(id, "no")), CalendarEventNotFoundError);
  await assert.rejects(updateCalendarEvent(c, peer, mine, event(foreign, "no")), CalendarEventNotFoundError);
  await updateCalendarEvent(c, peer, mine, event(local, "mine"));
  await updateCalendarEvent(c, peer, mine, event(id, "back"));
  await assert.rejects(updateCalendarList(c, peer, id, { name: "no" }), CalendarListNotFoundError);
  await assert.rejects(deleteCalendarList(c, peer, id), CalendarListNotFoundError);
  await act(owner, "remove", { userId: peer });
  await assert.rejects(act(peer, "join", { token }), denied);
  await assert.rejects(createCalendarEvent(c, peer, event(id, "no")), CalendarEventNotFoundError);
  const after = await queryCalendar(c, peer, range);
  assert.ok(!after.lists.some(l => l.id === id));
  assert.deepEqual(after.events.map(e => e.title).sort(), ["back", "invited", "予定あり"]);
  assert.equal(after.events.find(e => e.id === mine).calendar_list_id, local);
  assert.ok(!(await queryCalendar(c, owner, range)).events.some(e => e.id === mine));
});

for (const action of ["leave", "delete", "withdraw owner", "withdraw member"]) {
  test("calendar sharing cleanup: " + action, enabled, async t => {
    const { c, owner, peer, id, act, join } = await setup(t);
    await join(peer);
    await createCalendarEvent(c, peer, event(id, "peer"));
    await createCalendarEvent(c, owner, event(id, "owner"));
    if (action === "leave") await act(peer, "remove", { userId: peer });
    else if (action === "delete") await deleteCalendarList(c, owner, id);
    else {
      const { rows: [user] } = await c.query("SELECT supabase_id FROM users WHERE id=$1", [action === "withdraw owner" ? owner : peer]);
      await deleteAccount(c, user.supabase_id);
    }
    for (const table of ["calendar_list_memberships", "calendar_list_invites"]) {
      assert.equal((await c.query("SELECT 1 FROM " + table + " WHERE calendar_list_id=$1", [id])).rowCount, 0);
    }
    const saved = await c.query("SELECT e.user_id, l.user_id AS label_owner FROM calendar_events e JOIN calendar_lists l ON l.id=e.calendar_list_id WHERE e.user_id IN ($1,$2)", [owner, peer]);
    assert.equal(saved.rowCount, action.startsWith("withdraw") ? 1 : 2);
    assert.ok(saved.rows.every(e => e.user_id === e.label_owner));
  });
}

test("detaching a member never shares their events with a different partner", enabled, async t => {
  const { c, owner, peer, other, id, join, act } = await setup(t);
  const second = await seedCalendarList(c, peer);
  const { invite } = await shareCalendar(c, peer, { action: "create", id: second });
  await shareCalendar(c, other, { action: "join", token: invite.token });
  await join(peer);
  await createCalendarEvent(c, peer, event(id, "first partner only"));
  await act(owner, "remove", { userId: peer });
  assert.equal((await queryCalendar(c, other, range)).events.length, 0);
  assert.equal((await queryCalendar(c, peer, range)).events.length, 1);
});
