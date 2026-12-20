import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import pg from "pg";
import { authzDbUrl } from "./helpers/authz-db.mjs";
import { baselineSql, functionSql, productionChain } from "../scripts/schema-source.mjs";

// production DB alignment SQL. Each file is replayed (twice, to prove
// idempotency) against the production state recorded in the 2026-11-15
// fingerprint comparison, then against the canonical state, plus the rollback
// files. Runs in its own throwaway database next to AUTHZ_TEST_DATABASE_URL
// (documents ALTER TYPE takes ACCESS EXCLUSIVE; the shared authz fixture must
// not be locked or altered), dropped at the end.
const read = (rel) => readFileSync(new URL(rel, import.meta.url), "utf8");
const sql = (name) => read(`../sql/${name}`);
const WRITER = "renote_prod_workers_writer";
const READER = "renote_prod_workers_reader";
const STG_WRITER = "renote_workers_writer";
const ROLES = [WRITER, READER, STG_WRITER, "workers_reader", "anon", "authenticated", "service_role"];
const PE_COLUMNS = ["user_id", "anonymous_id", "event_name", "occurred_at", "surface", "properties", "created_at"];
const INIT_LOCK_KEY = 811001; // same advisory lock as helpers/authz-db.mjs: roles are cluster-wide

const enabled = { skip: authzDbUrl() ? false : "AUTHZ_TEST_DATABASE_URL is not set" };
let admin;
let db;
let dbName;

before(async () => {
  if (!authzDbUrl()) return;
  const base = new URL(authzDbUrl());
  dbName = `${base.pathname.slice(1)}_align1116`.replace(/[^a-z0-9_]/g, "_");
  admin = new pg.Client({ connectionString: authzDbUrl() });
  await admin.connect();
  await admin.query("SELECT pg_advisory_lock($1)", [INIT_LOCK_KEY]);
  try {
    await admin.query(`DO $$ DECLARE r text; BEGIN FOREACH r IN ARRAY ARRAY[${ROLES.map((r) => `'${r}'`).join(",")}] LOOP
      IF to_regrole(r) IS NULL THEN EXECUTE format('CREATE ROLE %I NOLOGIN NOSUPERUSER NOBYPASSRLS', r); END IF;
    END LOOP; END $$`);
  } finally {
    await admin.query("SELECT pg_advisory_unlock($1)", [INIT_LOCK_KEY]);
  }
  await admin.query(`DROP DATABASE IF EXISTS ${dbName}`);
  await admin.query(`CREATE DATABASE ${dbName}`);
  const url = new URL(authzDbUrl());
  url.pathname = `/${dbName}`;
  const loader = new pg.Client({ connectionString: url.toString() });
  await loader.connect();
  await loader.query(baselineSql() + "\n" + functionSql());
  await loader.end();
  db = new pg.Client({ connectionString: url.toString() });
  await db.connect();
  await db.query(`GRANT USAGE ON SCHEMA public TO ${ROLES.join(",")}`);
  // The production auto-RLS event trigger + default privileges (permanent in production).
  await db.query(sql("rls-auto-enable-new-tables.sql"));
});

after(async () => {
  if (db) await db.end();
  if (admin) {
    await admin.query(`DROP DATABASE IF EXISTS ${dbName}`);
    await admin.end();
  }
});

const one = async (text, params) => (await db.query(text, params)).rows[0];
// Like psql -v ON_ERROR_STOP=1: a failing file leaves nothing behind (its own
// BEGIN is rolled back) and the session is usable again.
const apply = async (name, times = 1) => {
  for (let i = 0; i < times; i += 1) {
    try { await db.query(sql(name)); } catch (error) { await db.query("ROLLBACK"); throw error; }
  }
};
const asRole = async (role, fn) => {
  await db.query(`SET ROLE ${role}`);
  try { return await fn(); } finally { await db.query("RESET ROLE"); }
};
const tableAcl = async (table, role) => (await db.query(
  `SELECT a.privilege_type FROM pg_class c, aclexplode(c.relacl) a
   WHERE c.oid = $1::regclass AND a.grantee = $2::regrole ORDER BY 1`, [table, role])).rows.map((r) => r.privilege_type);
const columnPriv = async (table, role, priv) => (await db.query(
  `SELECT attname FROM pg_attribute WHERE attrelid = $1::regclass AND attnum > 0 AND NOT attisdropped
     AND has_column_privilege($2, attrelid, attname, $3) ORDER BY attname`, [table, role, priv])).rows.map((r) => r.attname);
const policies = async (table) => (await db.query(
  `SELECT policyname, roles::text[] AS roles FROM pg_policies WHERE schemaname = 'public' AND tablename = $1 ORDER BY 1`,
  [table])).rows.map((r) => `${r.policyname}:${r.roles.join("|")}`);

// ---- 3-2 product_events ---------------------------------------------------

async function productEventsProductionState() {
  // Production on 2026-11-15: create-product-events-production.sql (old version)
  // left table-level SELECT, INSERT and the compat UPDATE(user_id, anonymous_id);
  // no column-level INSERT.
  await db.query(`ALTER TABLE public.product_events ENABLE ROW LEVEL SECURITY;
    DROP POLICY IF EXISTS renote_workers_writer_all ON public.product_events;
    CREATE POLICY renote_workers_writer_all ON public.product_events FOR ALL TO ${WRITER} USING (true) WITH CHECK (true);
    REVOKE ALL ON TABLE public.product_events FROM ${WRITER};
    GRANT SELECT, INSERT ON TABLE public.product_events TO ${WRITER};
    GRANT UPDATE (user_id, anonymous_id) ON TABLE public.product_events TO ${WRITER};
    GRANT USAGE, SELECT ON SEQUENCE public.product_events_id_seq TO ${WRITER};`);
}

test("product_events: the 7 granted columns cover exactly what the Worker inserts", () => {
  const events = read("../src/events.ts");
  const insert = events.match(/INSERT INTO product_events \(([^)]+)\)/);
  assert.ok(insert, "INSERT_PRODUCT_EVENT_SQL not found in src/events.ts");
  const workerColumns = insert[1].split(",").map((c) => c.trim());
  for (const column of workerColumns) assert.ok(PE_COLUMNS.includes(column), `${column} is not granted`);
  assert.deepEqual(PE_COLUMNS.filter((c) => !workerColumns.includes(c)), ["created_at"]);
  for (const file of ["product-events-insert-columns-production.sql", "grant-writer-production.sql", "create-product-events-production.sql"]) {
    assert.ok(sql(file).includes(`INSERT (${PE_COLUMNS.join(", ")})`), `${file} must grant the same 7 columns`);
  }
});

test("product_events: table-level INSERT becomes 7-column INSERT, idempotent, Worker INSERT still works", enabled, async () => {
  await productEventsProductionState();
  assert.deepEqual(await tableAcl("public.product_events", WRITER), ["INSERT", "SELECT"]);
  await apply("product-events-insert-columns-production.sql", 2);
  assert.deepEqual(await tableAcl("public.product_events", WRITER), ["SELECT"]);
  assert.deepEqual(await columnPriv("public.product_events", WRITER, "INSERT"), [...PE_COLUMNS].sort());
  // 3-1 is a separate file: the compat UPDATE stays until it is applied.
  assert.deepEqual(await columnPriv("public.product_events", WRITER, "UPDATE"), ["anonymous_id", "user_id"]);
  const workerInsert = read("../src/events.ts").match(/const INSERT_PRODUCT_EVENT_SQL = `([^`]+)`/)[1];
  await asRole(WRITER, () => db.query(workerInsert, [null, crypto.randomUUID(), "align_probe", new Date().toISOString(), "web", "{}"]));
  await assert.rejects(asRole(WRITER, () => db.query(
    "INSERT INTO product_events (id, event_name, occurred_at, surface) VALUES (-1, 'x', now(), 'web')")), /permission denied/);
  await db.query("DELETE FROM public.product_events WHERE event_name = 'align_probe'");
});

test("product_events: 3-1 then 3-2 (either order) ends at the canonical ACL; create file re-run keeps it", enabled, async () => {
  await productEventsProductionState();
  await apply("product-events-column-update-revoke-production.sql");
  await apply("product-events-insert-columns-production.sql");
  const canonical = async () => {
    assert.deepEqual(await tableAcl("public.product_events", WRITER), ["SELECT"]);
    assert.deepEqual(await columnPriv("public.product_events", WRITER, "INSERT"), [...PE_COLUMNS].sort());
    assert.deepEqual(await columnPriv("public.product_events", WRITER, "UPDATE"), []);
  };
  await canonical();
  await apply("create-product-events-production.sql", 2);
  await canonical();
  await productEventsProductionState();
  await apply("product-events-insert-columns-production.sql");
  await apply("product-events-column-update-revoke-production.sql");
  await canonical();
});

test("product_events: create file verification checks every column and table-level INSERT", () => {
  const verify = sql("create-product-events-production.sql").split("-- Verification")[1];
  assert.ok(verify.includes(`ARRAY[${PE_COLUMNS.map((c) => `'${c}'`).join(", ")}]`), "all 7 columns are verified");
  assert.match(verify, /aclexplode/);
  assert.match(verify, /must not INSERT public\.product_events\.id/);
});

test("product_events: rollback restores table-level INSERT and the file re-applies", enabled, async () => {
  await productEventsProductionState();
  await apply("product-events-insert-columns-production.sql");
  await apply("product-events-insert-columns-rollback.sql", 2);
  assert.ok((await tableAcl("public.product_events", WRITER)).includes("INSERT"));
  await apply("product-events-insert-columns-production.sql");
  assert.deepEqual(await tableAcl("public.product_events", WRITER), ["SELECT"]);
});

// ---- 4 withdrawal_storage_cleanups ----------------------------------------

const WSC = "withdrawal_storage_cleanups";
const CANONICAL_WSC_POLICIES = [`renote_workers_reader_select:${READER}`, `renote_workers_writer_all:${WRITER}`];
const OLD_CREATE_LOOP = `DO $$ DECLARE r text; BEGIN
  FOREACH r IN ARRAY ARRAY['renote_workers_writer', 'renote_prod_workers_writer'] LOOP
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.withdrawal_storage_cleanups TO %I', r);
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public'
      AND tablename = 'withdrawal_storage_cleanups' AND policyname = r || '_all') THEN
      EXECUTE format('CREATE POLICY %I ON public.withdrawal_storage_cleanups FOR ALL TO %I USING (true) WITH CHECK (true)', r || '_all', r);
    END IF;
  END LOOP; END $$;`;

async function recreateWithdrawalTable() {
  await db.query(`DROP TABLE IF EXISTS public.${WSC}`);
  // The create file is the only DDL source for this table in production; the
  // auto-RLS event trigger and default privileges fire on CREATE TABLE.
  await db.query(sql("create-withdrawal-storage-cleanups-production.sql").match(/CREATE TABLE IF NOT EXISTS public\.withdrawal_storage_cleanups \([\s\S]*?\n\);/)[0]);
}

test("withdrawal_storage_cleanups: old create loop reproduces the production drift and the STG name collision", enabled, async () => {
  await recreateWithdrawalTable();
  await db.query(OLD_CREATE_LOOP);
  // Production state: duplicate prod-writer policy, reader SELECT from default
  // privileges, and no policy at all for the STG writer (renote_workers_writer_all
  // already existed for the prod writer, so the NOT EXISTS name check skipped it).
  assert.deepEqual(await policies(WSC), [...CANONICAL_WSC_POLICIES, `renote_prod_workers_writer_all:${WRITER}`].sort());
  assert.deepEqual(await tableAcl(`public.${WSC}`, READER), ["SELECT"]);
  assert.deepEqual(await tableAcl(`public.${WSC}`, STG_WRITER), ["DELETE", "INSERT", "SELECT", "UPDATE"]);
  await assert.rejects(asRole(STG_WRITER, () => db.query(`INSERT INTO public.${WSC} (supabase_id) VALUES (gen_random_uuid())`)),
    /row-level security/);
});

test("withdrawal_storage_cleanups: align drops the duplicate policy and reader SELECT, idempotent, writer still works", enabled, async () => {
  await recreateWithdrawalTable();
  await db.query(OLD_CREATE_LOOP);
  await apply("withdrawal-storage-cleanups-align-production.sql", 2);
  assert.deepEqual(await policies(WSC), CANONICAL_WSC_POLICIES);
  assert.deepEqual(await tableAcl(`public.${WSC}`, READER), []);
  assert.deepEqual(await tableAcl(`public.${WSC}`, WRITER), ["DELETE", "INSERT", "SELECT", "UPDATE"]);
  // STG grants are untouched (shared DB). The STG writer still has no permissive
  // policy here; The app decided not to add one before item 8 is settled.
  assert.deepEqual(await tableAcl(`public.${WSC}`, STG_WRITER), ["DELETE", "INSERT", "SELECT", "UPDATE"]);
  await asRole(WRITER, async () => {
    const id = (await db.query(`INSERT INTO public.${WSC} (supabase_id) VALUES (gen_random_uuid()) RETURNING supabase_id`)).rows[0].supabase_id;
    assert.equal((await db.query(`DELETE FROM public.${WSC} WHERE supabase_id = $1 RETURNING 1`, [id])).rowCount, 1);
  });
  await assert.rejects(asRole(READER, () => db.query(`SELECT 1 FROM public.${WSC}`)), /permission denied/);
  // Re-running the fixed create file must not resurrect either item.
  await apply("create-withdrawal-storage-cleanups-production.sql", 2);
  assert.deepEqual(await policies(WSC), CANONICAL_WSC_POLICIES);
  assert.deepEqual(await tableAcl(`public.${WSC}`, READER), []);
});

test("withdrawal_storage_cleanups: align refuses to drop the duplicate when the standard policy is missing", enabled, async () => {
  await recreateWithdrawalTable();
  await db.query(OLD_CREATE_LOOP);
  await db.query(`DROP POLICY renote_workers_writer_all ON public.${WSC}`);
  await assert.rejects(apply("withdrawal-storage-cleanups-align-production.sql"), /missing or differs/);
  assert.ok((await policies(WSC)).includes(`renote_prod_workers_writer_all:${WRITER}`), "nothing may change on refusal");
});

test("withdrawal_storage_cleanups: fixed create file on a fresh table yields the canonical state", enabled, async () => {
  await db.query(`DROP TABLE IF EXISTS public.${WSC}`);
  await apply("create-withdrawal-storage-cleanups-production.sql", 2);
  assert.deepEqual(await policies(WSC), CANONICAL_WSC_POLICIES);
  assert.deepEqual(await tableAcl(`public.${WSC}`, READER), []);
  assert.deepEqual(await tableAcl(`public.${WSC}`, WRITER), ["DELETE", "INSERT", "SELECT", "UPDATE"]);
  for (const role of ["anon", "authenticated", "service_role"]) assert.deepEqual(await tableAcl(`public.${WSC}`, role), []);
});

test("withdrawal_storage_cleanups: rollback restores the pre-align production state", enabled, async () => {
  await recreateWithdrawalTable();
  await db.query(OLD_CREATE_LOOP);
  await apply("withdrawal-storage-cleanups-align-production.sql");
  await apply("withdrawal-storage-cleanups-align-rollback.sql", 2);
  assert.deepEqual(await policies(WSC), [...CANONICAL_WSC_POLICIES, `renote_prod_workers_writer_all:${WRITER}`].sort());
  assert.deepEqual(await tableAcl(`public.${WSC}`, READER), ["SELECT"]);
  await apply("withdrawal-storage-cleanups-align-production.sql");
  assert.deepEqual(await policies(WSC), CANONICAL_WSC_POLICIES);
});

// ---- 5 documents.closed_at ------------------------------------------------

const closedAtType = async () => (await one(
  "SELECT format_type(atttypid, atttypmod) AS t FROM pg_attribute WHERE attrelid = 'public.documents'::regclass AND attname = 'closed_at' AND NOT attisdropped"))?.t ?? null;
const relfilenode = async () => (await one("SELECT pg_relation_filenode('public.documents') AS f")).f;

async function seedDocument(closedAt) {
  const user = (await one(`INSERT INTO users (supabase_id, email, username, public_id, display_name, created_at, updated_at)
    VALUES (gen_random_uuid(), 'align1116@example.com', 'align1116', 'rn_align11160', 'align', now(), now()) RETURNING id`)).id;
  return (await one(`INSERT INTO documents (user_id, title, document_type, generated_at, created_at, updated_at, closed_at)
    VALUES ($1, 'align', 'draft', now(), now(), now(), $2) RETURNING id`, [user, closedAt])).id;
}

test("documents.closed_at: file pins lock_timeout and the canonical timestamp(6)", () => {
  const file = sql("add-documents-closed-at-production.sql");
  assert.match(file, /^BEGIN;\nSET LOCAL lock_timeout = '\d+s';\nSET LOCAL statement_timeout = '\d+s';/m);
  assert.match(read("../sql/schema/baseline.sql"), /closed_at timestamp\(6\) without time zone/);
  assert.equal((file.match(/ALTER COLUMN closed_at TYPE/g) ?? []).length, 2, "one ALTER per source type, never chained");
});

test("documents.closed_at: timestamptz (production) is converted with one rewrite, values kept as UTC, idempotent", enabled, async () => {
  await db.query("SET TIME ZONE 'Asia/Tokyo'");
  try {
    await db.query("ALTER TABLE public.documents ALTER COLUMN closed_at TYPE timestamptz USING (closed_at AT TIME ZONE 'UTC')");
    const doc = await seedDocument("2026-11-15T03:04:05.123456Z");
    const before = await relfilenode();
    await apply("add-documents-closed-at-production.sql");
    const afterFirst = await relfilenode();
    assert.notEqual(afterFirst, before, "timestamptz -> timestamp(6) rewrites the table");
    assert.equal(await closedAtType(), "timestamp(6) without time zone");
    assert.equal((await one("SELECT closed_at::text AS v FROM documents WHERE id = $1", [doc])).v, "2026-11-15 03:04:05.123456");
    await apply("add-documents-closed-at-production.sql");
    assert.equal(await relfilenode(), afterFirst, "re-run must not rewrite again");
    assert.ok(await one("SELECT 1 AS ok FROM pg_indexes WHERE indexname = 'index_documents_on_user_id_and_closed_at'"));
    assert.ok(await one("SELECT 1 AS ok FROM schema_migrations WHERE version = '20260927120000'"));
    // rollback returns to timestamptz with the same instant, and the file converts back.
    await apply("documents-closed-at-timestamptz-rollback.sql", 2);
    assert.equal(await closedAtType(), "timestamp with time zone");
    assert.equal((await one("SELECT (closed_at AT TIME ZONE 'UTC')::text AS v FROM documents WHERE id = $1", [doc])).v, "2026-11-15 03:04:05.123456");
    await apply("add-documents-closed-at-production.sql");
    assert.equal(await closedAtType(), "timestamp(6) without time zone");
  } finally {
    await db.query("RESET TIME ZONE");
  }
});

test("documents.closed_at: plain timestamp is relabelled to timestamp(6) without a rewrite; missing column is added", enabled, async () => {
  await db.query("ALTER TABLE public.documents ALTER COLUMN closed_at TYPE timestamp without time zone");
  assert.equal(await closedAtType(), "timestamp without time zone");
  const before = await relfilenode();
  await apply("add-documents-closed-at-production.sql", 2);
  assert.equal(await closedAtType(), "timestamp(6) without time zone");
  assert.equal(await relfilenode(), before);
  await db.query("ALTER TABLE public.documents DROP COLUMN closed_at");
  await apply("add-documents-closed-at-production.sql", 2);
  assert.equal(await closedAtType(), "timestamp(6) without time zone");
});

// ---- withdrawn_users column INSERT ---------------------------------

const TOMBSTONE = "public.withdrawn_users";
async function assertTombstoneGrants() {
  assert.equal((await one("SELECT has_table_privilege($1, $2, 'INSERT') AS allowed", [WRITER, TOMBSTONE])).allowed, false);
  assert.ok(!(await tableAcl(TOMBSTONE, WRITER)).includes("INSERT"), "writer must have no table INSERT ACL");
  assert.deepEqual(await columnPriv(TOMBSTONE, WRITER, "INSERT"), ["email", "supabase_id"]);
  assert.deepEqual(await columnPriv(TOMBSTONE, WRITER, "UPDATE"), []);
}
const tombstoneOtherAccess = async () => ({
  reader: await tableAcl(TOMBSTONE, READER),
  staging: await tableAcl(TOMBSTONE, STG_WRITER),
  stagingInsert: await columnPriv(TOMBSTONE, STG_WRITER, "INSERT"),
  policies: await policies("withdrawn_users"),
  rls: (await one("SELECT relrowsecurity FROM pg_class WHERE oid=$1::regclass", [TOMBSTONE])).relrowsecurity,
});

test("withdrawn_users: production SQL chain leaves only the two Worker INSERT columns", enabled, async () => {
  // Production roles are already provisioned by the shared authz fixture.
  // Do not mutate their cluster-wide LOGIN/INHERIT attributes while other
  // authz files use them. CI security/PG17 runs the complete role bootstrap.
  // The lock must be held on the shared authz DB connection: advisory
  // locks are per database, while role creation affects the whole cluster.
  await admin.query("SELECT pg_advisory_lock($1)", [INIT_LOCK_KEY]);
  try {
    for (const file of productionChain().filter(name => name !== "create-production-roles.sql")) await apply(file);
  } finally { await admin.query("SELECT pg_advisory_unlock($1)", [INIT_LOCK_KEY]); }
  await assertTombstoneGrants();
});

test("withdrawn_users: both grant files repair legacy table/column INSERTs and stay idempotent in either order", enabled, async () => {
  const before = await tombstoneOtherAccess();
  for (const files of [
    ["create-withdrawn-users-production.sql"],
    ["grant-writer-production.sql"],
    ["create-withdrawn-users-production.sql", "grant-writer-production.sql"],
    ["grant-writer-production.sql", "create-withdrawn-users-production.sql"],
  ]) {
    await db.query(`GRANT INSERT ON TABLE ${TOMBSTONE} TO ${WRITER}; GRANT INSERT(withdrawn_at) ON ${TOMBSTONE} TO ${WRITER}`);
    for (const file of files) await apply(file, 2);
    await assertTombstoneGrants();
    assert.deepEqual(await tombstoneOtherAccess(), before, "reader/STG access, RLS and policies must stay unchanged");
  }
});

test("withdrawn_users: actual Worker INSERT succeeds and is idempotent; specifying withdrawn_at is denied", enabled, async () => {
  await apply("create-withdrawn-users-production.sql");
  const statement = read("../src/account-writes.ts").match(/"(INSERT INTO withdrawn_users [^"\n]+)"/)?.[1];
  assert.ok(statement, "actual account withdrawal INSERT must be tested");
  const subject = crypto.randomUUID(), email = "withdrawn-grant-fixture@example.invalid";
  try {
    await asRole(WRITER, async () => {
      await db.query(statement, [subject, email]);
      await db.query(statement, [subject, email]);
      const stored = (await db.query("SELECT email, withdrawn_at FROM withdrawn_users WHERE supabase_id=$1", [subject])).rows;
      assert.equal(stored.length, 1);
      assert.equal(stored[0].email, email);
      assert.ok(Number.isFinite(stored[0].withdrawn_at.getTime()), "withdrawn_at must come from its DB default");
      await assert.rejects(db.query(
        "INSERT INTO withdrawn_users (supabase_id, email, withdrawn_at) VALUES ($1, $2, $3)",
        [crypto.randomUUID(), email, "2000-01-01T00:00:00Z"]), error => error.code === "42501");
      for (const command of ["UPDATE withdrawn_users SET email=NULL", "DELETE FROM withdrawn_users"]) {
        await assert.rejects(db.query(command), error => error.code === "42501");
      }
      assert.equal(Number((await db.query("SELECT public.release_withdrawn_email($1) AS released", [email])).rows[0].released), 1);
    });
  } finally { await db.query("DELETE FROM public.withdrawn_users WHERE supabase_id=$1", [subject]); }
});

test("calendar sharing upgrade is repeatable, restricted to Workers and optional before rollout", enabled, async () => {
  const { sharingReady, shareCalendar } = await import("../src/calendar-sharing.ts");
  const { queryCalendar } = await import("../src/calendar.ts");
  const { seedUser } = await import("./helpers/authz-db.mjs");
  const user = await seedUser(db, "pre_sharing");
  await db.query("DROP TABLE calendar_list_memberships,calendar_list_invites");
  assert.equal(await sharingReady(db), false);
  await assert.rejects(shareCalendar(db, user, { action: "members", id: "1" }), e => e.status === 503);
  const data = await queryCalendar(db, user, { startAt: "2026-01-01", endAt: "2026-02-01" });
  assert.equal(data.lists.length, 1);
  for (let i = 0; i < 2; i++) await db.query(sql("create-calendar-list-sharing-production.sql"));
  assert.equal(await sharingReady(db), true);
  const [tables, roles] = await db.query(sql("verify-calendar-list-sharing-production.sql"));
  assert.equal(tables.rowCount, 2);
  for (const row of tables.rows) assert.ok(row.rls_enabled && row.api_roles_denied && row.both_fks && row.primary_key && row.unique_key);
  assert.equal(roles.rowCount, 8);
  for (const row of roles.rows) {
    assert.ok(row.can_read && !row.can_update);
    assert.equal(row.event_writer_ready, row.rolname.endsWith("writer"));
    assert.equal(row.can_insert, row.rolname.endsWith("writer"));
    assert.equal(row.can_delete, row.rolname.endsWith("writer"));
  }
});

test("calendar sharing works under the production writer grants and RLS", enabled, async () => {
  const { shareCalendar } = await import("../src/calendar-sharing.ts");
  const { queryCalendar, deleteCalendarList } = await import("../src/calendar.ts");
  const { createCalendarEvent, updateCalendarEvent } = await import("../src/calendar-event-writes.ts");
  const { seedUser, seedCalendarList } = await import("./helpers/authz-db.mjs");
  const owner = await seedUser(db, "real_owner"), peer = await seedUser(db, "real_peer");
  const id = await seedCalendarList(db, owner);
  const range = { startAt: "2026-01-01", endAt: "2026-02-01" };
  await asRole(WRITER, async () => {
    const { invite } = await shareCalendar(db, owner, { action: "create", id });
    await shareCalendar(db, peer, { action: "join", token: invite.token });
    const input = { calendar_list_id: id, title: "one", start_at: "2026-01-05T10:00Z", end_at: "2026-01-05T11:00Z" };
    const { event } = await createCalendarEvent(db, peer, input);
    await updateCalendarEvent(db, peer, event.id, { ...input, title: "two" });
    assert.equal((await queryCalendar(db, owner, range)).events[0].title, "two");
    assert.equal((await shareCalendar(db, peer, { action: "members", id })).members.length, 2);
    await deleteCalendarList(db, owner, id);
    assert.equal((await queryCalendar(db, peer, range)).events[0].title, "two");
  });
});

test("calendar memo migration is optional, repeatable and column scoped", enabled, async () => {
  const { calendarMemos } = await import("../src/calendar-memos.ts");
  const { queryCalendar, deleteCalendarList } = await import("../src/calendar.ts");
  const { queryMemos, createMemoInTransaction, updateMemo } = await import("../src/memos.ts");
  const { seedUser, seedCalendarList, seedCalendarEvent } = await import("./helpers/authz-db.mjs");
  const owner = await seedUser(db, "pre_memos");
  const id = await seedCalendarList(db, owner);
  const event = await seedCalendarEvent(db, owner, id);
  const list = { kind: "lists", id };
  const input = { memo_text: "fixture" };
  await db.query("ALTER TABLE memos DROP COLUMN calendar_list_id, DROP COLUMN calendar_event_id");
  await asRole(WRITER, async () => {
    const data = await queryCalendar(db, owner, { startAt: "2026-10-01", endAt: "2026-11-01" });
    assert.ok(!data.lists[0].memos_enabled && !data.events[0].memos_enabled);
    await assert.rejects(calendarMemos(db, owner, list), e => e.status === 503);
    await assert.rejects(calendarMemos(db, owner, list, input), e => e.status === 503);
    const personal = await createMemoInTransaction(db, owner, input);
    await updateMemo(db, owner, personal, input);
    assert.equal((await queryMemos(db, owner, {})).memos.length, 1);
  });
  await apply("add-calendar-memos-production.sql", 2);
  const [cols, constraints, indexes, roles] = await db.query(sql("verify-calendar-memos-production.sql"));
  assert.equal(cols.rowCount, 2);
  assert.ok(cols.rows.every(r => r.nullable && r.column_type === "bigint"));
  assert.equal(constraints.rowCount, 3);
  assert.equal(indexes.rowCount, 2);
  assert.equal(roles.rowCount, 8);
  for (const row of roles.rows) {
    assert.ok(row.rls_enabled);
    const writer = row.rolname.endsWith("writer");
    assert.equal(row.can_insert, writer);
    assert.equal(row.can_update, writer && row.attname === "calendar_list_id");
    if (!writer) assert.ok(!row.can_read && !row.can_delete);
  }
  await asRole(WRITER, async () => {
    await calendarMemos(db, owner, list, input);
    await calendarMemos(db, owner, { kind: "events", id: event }, input);
    const { replacement_list } = await deleteCalendarList(db, owner, id);
    assert.equal((await calendarMemos(db, owner, { ...list, id: replacement_list.id })).memos.length, 1);
  });
});
