import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { before, after, test } from "node:test";
import pg from "pg";
import { baselineSql, functionSql } from "../scripts/schema-source.mjs";
import { authzDbUrl, seedUser, seedProject, seedTask } from "./helpers/authz-db.mjs";
import { PostgresProjectReader, updateProject, ProjectForbiddenError, ProjectNotFoundError, ProjectValidationError } from "../src/projects.ts";

// Separate DB: exercise old-schema DDL and the real writer grants without
// altering the schema/ACL used by other authz files running concurrently.
const enabled = { skip: !authzDbUrl() };
const readSql = name => readFileSync(new URL(`../sql/${name}`, import.meta.url), "utf8");
const roles = ["renote_workers_writer", "renote_prod_workers_writer", "renote_prod_workers_reader", "workers_reader", "anon", "authenticated", "service_role"];
let admin, client, dbName, owner, member, outsider, projectId;
before(async () => {
  if (!authzDbUrl()) return;
  const url = new URL(authzDbUrl());
  dbName = `${url.pathname.slice(1)}_completion1150`.replace(/[^a-z0-9_]/g, "_");
  admin = new pg.Client({ connectionString: url.toString() }); await admin.connect();
  await admin.query("SELECT pg_advisory_lock(811001)");
  try {
    await admin.query(`DO $$ DECLARE r text; BEGIN FOREACH r IN ARRAY ARRAY[${roles.map(r => `'${r}'`).join(",")}]
      LOOP IF to_regrole(r) IS NULL THEN EXECUTE format('CREATE ROLE %I NOLOGIN NOSUPERUSER NOBYPASSRLS',r); END IF; END LOOP; END $$`);
  } finally { await admin.query("SELECT pg_advisory_unlock(811001)"); }
  await admin.query(`DROP DATABASE IF EXISTS ${dbName}`); await admin.query(`CREATE DATABASE ${dbName}`);
  url.pathname = `/${dbName}`;
  client = new pg.Client({ connectionString: url.toString() }); await client.connect();
  await client.query(baselineSql() + "\n" + functionSql());
  await client.query("ALTER TABLE projects DROP COLUMN completed_at");
  owner = await seedUser(client, "pc_owner"); member = await seedUser(client, "pc_member"); outsider = await seedUser(client, "pc_other");
  projectId = await seedProject(client, owner, "Completion", { memberIds: [member] });
});
after(async () => {
  await client?.end();
  if (admin) { await admin.query(`DROP DATABASE IF EXISTS ${dbName}`); await admin.end(); }
});
const asWriter = async fn => {
  await client.query("SET ROLE renote_prod_workers_writer");
  try { return await fn(); } finally { await client.query("RESET ROLE"); }
};

test("pre-SQL list, timeline, detail and ordinary updates omit unavailable completion state", enabled, async () => {
  const reader = new PostgresProjectReader(client, owner);
  assert.equal(Object.hasOwn((await reader.list({})).projects[0], "completed_at"), false);
  const timeline = await reader.timeline();
  assert.deepEqual(timeline.projects, [{
    id: projectId, name: "Completion", role: "owner", total_task_count: 0, completed_task_count: 0,
  }]);
  assert.equal(Object.hasOwn((await reader.show(projectId)).project, "completed_at"), false);
  const updated = await updateProject(client, owner, projectId, { outcome: "SQL適用前の通常編集" });
  assert.equal(updated.project.outcome, "SQL適用前の通常編集");
  assert.equal(Object.hasOwn(updated.project, "completed_at"), false);
});

test("completion SQL upgrades old rows as NULL and re-applies without changing rows or broadening grants", enabled, async () => {
  for (let i = 0; i < 2; i++) await client.query(readSql("add-project-completion-production.sql"));
  assert.equal((await client.query("SELECT completed_at FROM projects WHERE id=$1", [projectId])).rows[0].completed_at, null);
  assert.equal((await new PostgresProjectReader(client, owner).timeline()).projects[0].completed_at, null);
  const column = (await client.query(`SELECT data_type, datetime_precision, is_nullable, column_default
    FROM information_schema.columns WHERE table_schema='public' AND table_name='projects' AND column_name='completed_at'`)).rows[0];
  assert.deepEqual(column, { data_type: "timestamp without time zone", datetime_precision: 6, is_nullable: "YES", column_default: null });
  for (const role of roles) {
    const permissions = (await client.query(`SELECT has_column_privilege($1,'projects','completed_at','UPDATE') AS col,
      has_table_privilege($1,'projects','UPDATE') AS tbl`, [role])).rows[0];
    assert.equal(permissions.col, role.endsWith("workers_writer"), role);
    assert.equal(permissions.tbl, false, role);
  }
  await client.query(readSql("grant-writer.sql"));
  await client.query(readSql("grant-writer-production.sql"));
  await client.query(readSql("enable-rls-production.sql"));
});

test("real owner completes/reopens idempotently; Task changes and other fields do not change completion", enabled, async () => {
  const first = await asWriter(() => updateProject(client, owner, projectId, { completed: true }));
  assert.ok(first.project.completed_at);
  const stored = async () => (await client.query("SELECT completed_at::text FROM projects WHERE id=$1", [projectId])).rows[0].completed_at;
  const timestamp = await stored();
  const clocks = async () => (await client.query("SELECT completed_at::text, last_activity_at::text, updated_at::text FROM projects WHERE id=$1", [projectId])).rows[0];
  const firstClocks = await clocks();
  assert.equal((await asWriter(() => updateProject(client, owner, projectId, { completed: true }))).project.completed_at, first.project.completed_at);
  assert.equal(await stored(), timestamp);
  assert.deepEqual(await clocks(), firstClocks);
  await asWriter(() => updateProject(client, owner, projectId, { outcome: "保持する成果", completed_at: "2099-01-01" }));
  assert.equal(await stored(), timestamp);
  const task = await seedTask(client, owner, { projectId });
  const listed = await asWriter(() => new PostgresProjectReader(client, member).list({}));
  const timeline = await asWriter(() => new PostgresProjectReader(client, member).timeline());
  assert.equal(timeline.projects[0].completed_at, first.project.completed_at);
  assert.equal(timeline.tasks[0].id, task);
  assert.equal(listed.projects[0].completed_at, first.project.completed_at);
  assert.equal(listed.projects[0].total_task_count, 1);
  assert.equal(listed.projects[0].completed_task_count, 0);
  await client.query(readSql("add-project-completion-production.sql"));
  assert.equal(await stored(), timestamp);
  assert.equal((await asWriter(() => updateProject(client, owner, projectId, { completed: false }))).project.completed_at, null);
  const reopenedClocks = await clocks();
  assert.equal((await asWriter(() => updateProject(client, owner, projectId, { completed: false }))).project.completed_at, null);
  assert.deepEqual(await clocks(), reopenedClocks);
  const edited = await asWriter(() => updateProject(client, owner, projectId, { completed: false, outcome: "再開後の編集" }));
  assert.equal(edited.project.outcome, "再開後の編集");
  assert.notEqual((await clocks()).updated_at, reopenedClocks.updated_at);
  await client.query("UPDATE tasks SET status='approved' WHERE id=$1", [task]);
  const active = (await asWriter(() => new PostgresProjectReader(client, owner).show(projectId))).project;
  assert.equal(active.completed_at, null);
  assert.equal(active.outcome, "再開後の編集");
  assert.equal(active.task_counts_by_status.approved, 1);
});

test("real writer rejects member/outsider/invalid completion and cannot bypass the Project owner check", enabled, async () => {
  for (const completed of [true, false]) {
    await assert.rejects(asWriter(() => updateProject(client, member, projectId, { completed })), ProjectForbiddenError);
    await assert.rejects(asWriter(() => updateProject(client, outsider, projectId, { completed })), ProjectNotFoundError);
  }
  for (const completed of [null, "false", 1, [], {}]) {
    await assert.rejects(asWriter(() => updateProject(client, owner, projectId, { completed })), ProjectValidationError);
  }
  assert.equal((await asWriter(() => new PostgresProjectReader(client, outsider).list({}))).projects.length, 0);
  assert.equal((await client.query("SELECT completed_at FROM projects WHERE id=$1", [projectId])).rows[0].completed_at, null);
  for (const role of ["workers_reader", "renote_prod_workers_reader", "anon", "authenticated", "service_role"]) {
    await client.query(`SET ROLE ${role}`);
    try { await assert.rejects(client.query("UPDATE projects SET completed_at=NOW() WHERE id=$1", [projectId]), e => e.code === "42501"); }
    finally { await client.query("RESET ROLE"); }
  }
});
