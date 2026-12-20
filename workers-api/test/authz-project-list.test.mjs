import assert from "node:assert/strict";
import { after, test } from "node:test";
import { PostgresProjectReader } from "../src/projects.ts";
import { authzDbUrl, makeAuthzDb, seedProject, seedTask, seedUser } from "./helpers/authz-db.mjs";

let pool;
after(async () => { await pool?.end(); });

test("Project list aggregates every Task state, excludes approved deadlines, and stays owner/member scoped", { skip: !authzDbUrl() }, async (t) => {
  const db = await makeAuthzDb(); pool = db.pool;
  const { client } = db; t.after(() => client.release());
  const owner = await seedUser(client, "list_owner");
  const member = await seedUser(client, "list_member");
  const outsider = await seedUser(client, "list_outsider");
  const active = await seedProject(client, owner, "Active", { memberIds: [member] });
  const empty = await seedProject(client, owner, "Empty");
  const complete = await seedProject(client, owner, "Complete");
  const hidden = await seedProject(client, outsider, "Hidden");
  for (const [status, scheduled] of [
    ["pending", "2026-11-26T09:00:00Z"], ["in_progress", null], ["revising", null],
    ["waiting_approval", null], ["failed", "2026-11-25T09:00:00Z"], ["approved", "2020-01-01T00:00:00Z"],
  ]) {
    const id = await seedTask(client, owner, { projectId: active });
    await client.query("UPDATE tasks SET status = $2, scheduled_at = $3 WHERE id = $1", [id, status, scheduled]);
  }
  const done = await seedTask(client, owner, { projectId: complete });
  await client.query("UPDATE tasks SET status = 'approved', scheduled_at = '2020-01-01' WHERE id = $1", [done]);
  const secret = await seedTask(client, outsider, { projectId: hidden });
  await client.query("UPDATE tasks SET scheduled_at = '2000-01-01' WHERE id = $1", [secret]);
  const listed = (await new PostgresProjectReader(client, owner).list({})).projects;
  const metrics = (project) => ({ total: project.total_task_count, completed: project.completed_task_count, next: project.nearest_scheduled_at });
  assert.deepEqual(metrics(listed.find(p => p.id === active)), { total: 6, completed: 1, next: "2026-11-25T09:00:00Z" });
  assert.deepEqual(metrics(listed.find(p => p.id === empty)), { total: 0, completed: 0, next: null });
  assert.deepEqual(metrics(listed.find(p => p.id === complete)), { total: 1, completed: 1, next: null });
  assert.equal(listed.some(p => p.id === hidden), false);
  const shared = (await new PostgresProjectReader(client, member).list({})).projects;
  assert.deepEqual(shared.map(p => p.id), [active]);
  assert.deepEqual(metrics(shared[0]), metrics(listed.find(p => p.id === active)));
  assert.deepEqual((await new PostgresProjectReader(client, outsider).list({})).projects.map(p => p.id), [hidden]);
  assert.equal(Object.hasOwn(shared[0], "_read_at"), false);
  assert.equal(Object.hasOwn(shared[0], "tasks"), false);

  // Completion must update progress and remove the last unfinished deadline.
  await client.query("UPDATE tasks SET status = 'approved' WHERE project_id = $1", [active]);
  const refreshed = (await new PostgresProjectReader(client, member).list({})).projects[0];
  assert.deepEqual(metrics(refreshed), { total: 6, completed: 6, next: null });
});
