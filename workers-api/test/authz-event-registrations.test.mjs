import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { authzDbUrl, authzInitOnce, makeAuthzDb, seedUser, seedCalendarList, seedCalendarEvent } from "./helpers/authz-db.mjs";
import { eventRegistration, RegistrationError } from "../src/calendar-registrations.ts";
import { deleteAccount } from "../src/account-writes.ts";
import { deleteCalendarList, queryCalendar } from "../src/calendar.ts";

const enabled = { skip: !authzDbUrl() };
const denied = e => e instanceof RegistrationError && e.status === 404;
const input = { registration_enabled: true, location: "Studio", capacity: 1, online_url: "https://example.org/meeting" };
const range = { startAt: "2099-01-01", endAt: "2099-01-02" };

async function setup(t) {
  const { pool, client: db } = await makeAuthzDb();
  t.after(() => db.release());
  await authzInitOnce(db, "public._sharing_lifecycle", readFileSync(new URL("../sql/product-events-lifecycle-production.sql", import.meta.url), "utf8"));
  const owner = await seedUser(db,"host"), a = await seedUser(db,"guest"), b = await seedUser(db,"other");
  const list = await seedCalendarList(db,owner);
  const id = await seedCalendarEvent(db,owner,list);
  await db.query("UPDATE calendar_events SET start_at='2099-01-01 08:00', end_at='2099-01-01 09:00' WHERE id=$1", [id]);
  const settings = (user, data) => eventRegistration(db,user,{ kind: "settings", id, input: data });
  const join = async (user,kind="register") => {
    const client = await pool.connect();
    try { return await eventRegistration(client,user,{ kind,slug }); }
    finally { client.release(); }
  };
  assert.equal((await settings(owner)).registration_enabled,false);
  const { public_slug: slug } = await settings(owner,input);
  return { db,owner,a,b,id,list,slug,settings,join };
}

test("publication is creator-only and disabled links stop working without losing seats", enabled, async t => {
  const {db,owner,a,b,id,list,slug,settings,join} = await setup(t);
  assert.match(slug,/^[A-Za-z0-9]{24}$/);
  await db.query("INSERT INTO calendar_list_memberships(calendar_list_id,user_id) VALUES($1,$2)", [list,a]);
  await assert.rejects(settings(a,input),denied);
  await assert.rejects(settings(b),denied);
  for (const invalid of [{ capacity:0 },{ capacity:1.2 },{online_url:"http://example.org"},{online_url:"javascript:void(0)"}]) {
    await assert.rejects(settings(owner,{...input,...invalid}),e=>e.status===422);
  }
  const page = await join("","public");
  assert.deepEqual(Object.keys(page).sort(),["description","end_at","host","location","remaining","start_at","title"]);
  assert.deepEqual(Object.keys(page.host).sort(),["avatar_url","display_name","username"]);
  assert.equal(page.remaining,1);
  assert.equal((await join(a,"mine")).online_url,null);
  assert.equal((await join(owner,"mine")).online_url,input.online_url);
  await assert.rejects(join(owner),e=>e.status===422);
  await assert.rejects(join(""),denied);
  assert.equal((await join(a)).online_url,input.online_url);
  const attendee = (await settings(owner)).attendees[0];
  assert.deepEqual(Object.keys(attendee).sort(),["display_name","registered_at","username"]);
  assert.equal((await join(b,"mine")).online_url,null);
  const calendar = await queryCalendar(db,a,range);
  const shared = calendar.events.find(e=>e.id===id);
  assert.ok(shared && !shared.can_manage_registration);
  assert.ok(!JSON.stringify(calendar).includes(slug));
  await settings(owner,{...input,registration_enabled:false});
  for (const kind of ["public","register","mine","cancel"]) await assert.rejects(join(a,kind),denied);
  assert.equal((await settings(owner)).attendees.length,1);
  assert.equal((await settings(owner,input)).public_slug,slug);
  await deleteCalendarList(db,owner,list);
  assert.equal((await join(a,"mine")).registered,true);
  assert.equal((await join("","public")).remaining,0);
});

test("concurrent last seat, idempotence, cancellation, reactivation, cutoff and withdrawal", enabled, async t => {
  const {db,owner,a,b,id,settings,join} = await setup(t);
  const results = await Promise.allSettled([join(a),join(b)]);
  const accepted = results.findIndex(r=>r.status==="fulfilled");
  assert.equal(results.filter(r=>r.status==="fulfilled").length,1);
  assert.equal(results[1-accepted].reason.message,"満席です");
  const [winner,other] = accepted===0 ? [a,b] : [b,a];
  assert.equal((await join(winner)).remaining,0);
  assert.equal((await join(other,"cancel")).remaining,0);
  assert.equal((await join(winner,"cancel")).remaining,1);
  assert.equal((await join(winner,"mine")).online_url,null);
  await join(winner);
  assert.equal((await db.query("SELECT * FROM calendar_event_registrations WHERE calendar_event_id=$1",[id])).rowCount,1);
  await settings(owner,{...input,capacity:null});
  assert.equal((await join(other)).remaining,null);
  await assert.rejects(settings(owner,input),e=>e.status===422);
  await db.query("UPDATE calendar_events SET start_at='2000-01-01',end_at='2000-01-02' WHERE id=$1",[id]);
  await join(other,"cancel");
  await assert.rejects(join(other),e=>e.status===422);
  const withdraw = async user => {
    const {rows:[row]} = await db.query("SELECT supabase_id,email FROM users WHERE id=$1",[user]);
    await deleteAccount(db,row.supabase_id,row.email);
  };
  await withdraw(other);
  assert.equal((await db.query("SELECT * FROM calendar_event_registrations WHERE user_id=$1",[other])).rowCount,0);
  await withdraw(owner);
  assert.equal((await db.query("SELECT * FROM calendar_event_registrations WHERE calendar_event_id=$1",[id])).rowCount,0);
});

test("calendar stays usable without registration schema", enabled, async t => {
  const { db,owner,id,slug } = await setup(t);
  await db.query("BEGIN");
  try {
    await db.query("ALTER TABLE calendar_events DROP COLUMN online_url");
    const data = await queryCalendar(db,owner,range);
    assert.equal(data.events.find(e=>e.id===id).can_manage_registration,undefined);
    await assert.rejects(eventRegistration(db,"",{kind:"public",slug}),e=>e.status===503);
    await db.query("DROP TABLE calendar_event_registrations");
    await assert.rejects(eventRegistration(db,owner,{kind:"settings",id}),e=>e.status===503);
  } finally { await db.query("ROLLBACK"); }
});
