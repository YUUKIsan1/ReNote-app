import assert from "node:assert/strict";
import test from "node:test";
import { SignJWT } from "jose";
import { createWorker } from "../src/index.ts";
import { PostgresProjectReader } from "../src/projects.ts";
import { authzDbUrl, makeAuthzDb, seedProject, seedTask, seedUser } from "./helpers/authz-db.mjs";

const env = { SUPABASE_URL: "https://example.supabase.co", SUPABASE_JWT_SECRET: "freshness-fixture-signing-key-long-enough" };

// Model the documented Hyperdrive cache boundary, not PostgreSQL caching:
// matching parameterized SELECTs stay cached across writes/transactions.
// Real SQL, authorization and payload serialization still run against Postgres.
function resultCache(origin) {
  const cache = new Map();
  let hits = 0;
  return {
    get hits() { return hits; },
    async query(text, values) {
      const cacheable = /^\s*(?:SELECT|WITH)\b/i.test(text)
        && !/\b(?:CURRENT_TIMESTAMP|CURRENT_DATE)\b|\b(?:NOW|CLOCK_TIMESTAMP)\s*\(|\bFOR\s+UPDATE\b/i.test(text);
      const key = JSON.stringify([text, values]);
      if (cacheable && cache.has(key)) { hits++; return structuredClone(cache.get(key)); }
      const result = await origin.query(text, values);
      const saved = { rows: result.rows, rowCount: result.rowCount };
      if (cacheable) cache.set(key, structuredClone(saved));
      return saved;
    },
  };
}

async function fixture(t) {
  const { pool, client: reader } = await makeAuthzDb();
  const writer = await pool.connect();
  t.after(() => { reader.release(); writer.release(); });
  const owner = await seedUser(writer, "fresh_owner");
  const member = await seedUser(writer, "fresh_member");
  const outsider = await seedUser(writer, "fresh_outsider");
  const project = await seedProject(writer, owner, "Task read freshness", { memberIds: [member] });
  const task = await seedTask(writer, owner, { projectId: project });
  await writer.query("UPDATE tasks SET status = 'pending' WHERE id = $1", [task]);
  const options = {};
  for (const [key, canonical] of [["ready", "pending"], ["doing", "in_progress"], ["custom_doing", "in_progress"], ["review", "waiting_approval"]]) {
    const result = await writer.query(`INSERT INTO project_status_options
      (project_id, key, name, category, color, position, canonical_status, created_at, updated_at)
      VALUES ($1, $2, $2, 'in_progress', 'blue', $3, $4, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP) RETURNING id::text`,
    [project, key, Object.keys(options).length, canonical]);
    options[key] = result.rows[0].id;
  }
  await writer.query("UPDATE tasks SET project_status_option_id = $2 WHERE id = $1", [task, options.ready]);
  const cached = resultCache(reader);
  const route = (db) => createWorker(async (_env, session) => {
    const user = await reader.query("SELECT id::text FROM users WHERE supabase_id = $1::uuid", [session.subject]);
    return new PostgresProjectReader(db, user.rows[0].id);
  });
  const reads = route(cached), writes = route(writer);
  const tokens = {};
  for (const [name, id] of Object.entries({ owner, member, outsider })) {
    const { rows } = await writer.query("SELECT supabase_id::text FROM users WHERE id = $1", [id]);
    tokens[name] = await new SignJWT({ role: "authenticated" }).setProtectedHeader({ alg: "HS256" })
      .setSubject(rows[0].supabase_id).setIssuer(`${env.SUPABASE_URL}/auth/v1`).setAudience("authenticated")
      .setIssuedAt().setExpirationTime("5m").sign(new TextEncoder().encode(env.SUPABASE_JWT_SECRET));
  }
  async function call(method, path, body, actor = "owner", key) {
    const response = await (method === "GET" ? reads : writes).fetch(new Request(`https://worker.example${path}`, {
      method, headers: { ...(key ? { "Idempotency-Key": key } : {}), authorization: `Bearer ${tokens[actor]}`, "content-type": "application/json" },
      ...(body ? { body: JSON.stringify(body) } : {}),
    }), env);
    return { status: response.status, data: await response.json() };
  }
  return { writer, cached, project, task, options, call };
}

const params = { skip: !authzDbUrl() };

test("cache model holds matching SELECTs across a committed write, but not STABLE reads", params, async (t) => {
  const { writer, cached, task } = await fixture(t);
  const sql = "SELECT status FROM tasks WHERE id = $1";
  assert.equal((await cached.query(sql, [task])).rows[0].status, "pending");
  await writer.query("UPDATE tasks SET status = 'in_progress' WHERE id = $1", [task]);
  assert.equal((await cached.query(sql, [task])).rows[0].status, "pending");
  assert.equal(cached.hits, 1);
  assert.equal((await cached.query("SELECT CURRENT_TIMESTAMP, status FROM tasks WHERE id = $1", [task])).rows[0].status, "in_progress");
});

test("save then reopen/list stays current with warm read caches across separate DB connections", params, async (t) => {
  const { writer, project, task, options, call } = await fixture(t);
  const paths = [
    `/api/v1/tasks/${task}`, "/api/v1/tasks", "/api/v1/tasks?preview=project_list", `/api/v1/projects/${project}/tasks?view=story`,
    `/api/v1/projects/${project}/inbox`, "/api/v1/inbox", `/api/v1/projects/${project}`, "/api/v1/projects",
  ];
  for (const path of paths) assert.equal((await call("GET", path)).status, 200);
  // Repeated save/read cycles must not rely on cache expiry or retries.
  for (let n = 0; n < 10; n++) {
    const option = n % 2 ? options.custom_doing : options.doing;
    const canonical = n === 9 ? "waiting_approval" : "in_progress";
    const wanted = n === 9 ? options.review : option;
    const saved = await call("PATCH", `/api/v1/tasks/${task}/transition`, { status: canonical, status_option_id: wanted }, "member");
    assert.equal(saved.status, 200);
    assert.equal(saved.data.task.status, canonical);
    assert.equal(saved.data.task.status_option.id, wanted);
    const db = await writer.query("SELECT status, project_status_option_id::text AS option FROM tasks WHERE id = $1", [task]);
    assert.deepEqual(db.rows[0], { status: canonical, option: wanted });
    for (const path of paths) {
      const result = await call("GET", path);
      assert.equal(result.status, 200);
      assert.equal(JSON.stringify(result.data).includes("_read_at"), false, "internal DB timestamp is not an API field");
      const tasks = result.data.task ? [result.data.task] : result.data.tasks ?? result.data.sections?.flatMap((s) => s.tasks) ?? result.data.section?.tasks;
      if (tasks) {
        const row = tasks.find((row) => row.id === task);
        if (path === "/api/v1/inbox" && canonical !== "waiting_approval") assert.equal(row, undefined);
        else {
          assert.ok(row, `${path} must contain the saved Task`);
          assert.equal(row.status, canonical, `${path} returned stale status`);
          assert.equal(row.status_option.id, wanted, `${path} returned stale custom option`);
          if (path.endsWith("?view=story")) {
            assert.ok(row.status_events?.length, "story includes committed status events");
            assert.equal(row.status_events.at(-1).to_status, canonical);
          }
        }
      }
      if (result.data.project?.task_counts_by_status) assert.equal(result.data.project.task_counts_by_status[canonical], 1);
      if (result.data.progress) assert.equal(result.data.progress.tasks.close_waiting, canonical === "waiting_approval" ? 1 : 0);
      if (result.data.projects) assert.equal(result.data.projects.find((p) => p.id === project).awaiting_approval_count, canonical === "waiting_approval" ? 1 : 0);
    }
  }
  assert.equal((await call("GET", `/api/v1/tasks/${task}`, undefined, "outsider")).status, 404);
  assert.equal((await call("PATCH", `/api/v1/tasks/${task}/transition`, { status: "pending" }, "outsider")).status, 404);
});

test("task creation stores the project's exact status, its initial event and completion time", params, async t => {
  const { writer, project, options, call } = await fixture(t);
  const create = (input, actor = "owner", key) => call("POST", "/api/v1/tasks",
    { task: { project_id: project, title: "初期状態", ...input } }, actor, key);
  // Equal positions must follow numeric option order, including across a digit boundary.
  await writer.query(`INSERT INTO project_status_options
    (id, project_id, key, name, category, color, position, canonical_status, created_at, updated_at)
    OVERRIDING SYSTEM VALUE VALUES
    ($2, $1, 'first', 'First', 'in_progress', 'blue', 5, 'revising', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
    ($3, $1, 'second', 'Second', 'in_progress', 'blue', 5, 'revising', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`, [project, `90000${project}`, `100000${project}`]);
  const tied = await create({ status: "revising" });
  assert.equal(tied.data.task.status_option.id, `90000${project}`);
  const initial = await create({});
  assert.equal(initial.status, 201);
  assert.equal(initial.data.task.status, "pending");
  assert.equal(initial.data.task.status_option.id, options.ready);
  const custom = await create({ status_option_id: options.custom_doing }, "member", "create-with-status");
  assert.equal(custom.status, 201);
  assert.equal(custom.data.task.status, "in_progress");
  assert.equal(custom.data.task.status_option.id, options.custom_doing);
  assert.equal(custom.data.task.approved_at, null);
  const retry = await create({ status_option_id: options.custom_doing }, "member", "create-with-status");
  assert.equal(retry.data.task.id, custom.data.task.id);
  const done = await create({ status: "approved" });
  assert.equal(done.status, 201);
  assert.equal(done.data.task.status, "approved");
  assert.ok(done.data.task.approved_at);
  for (const { data: { task } } of [initial, custom, done]) {
    const events = await writer.query("SELECT event_type, to_status FROM task_status_events WHERE task_id = $1", [task.id]);
    assert.deepEqual(events.rows, [{ event_type: "created", to_status: task.status }]);
  }
})

test("completed task creation emits one completion per task, including custom options and retries", params, async t => {
  const { writer, project, call } = await fixture(t);
  const { rows: [option] } = await writer.query(`INSERT INTO project_status_options
    (project_id, key, name, category, color, position, canonical_status, created_at, updated_at)
    VALUES ($1, 'custom_done', '確認済み', 'complete', 'blue', 6, 'approved', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
    RETURNING id::text`, [project]);
  const create = (fields, key) => call("POST", "/api/v1/tasks",
    { task: { project_id: project, title: "完了の計測", ...fields } }, "owner", key);
  const ordinary = await create({ status: "approved" });
  const custom = await create({ status_option_id: option.id }, "approved-on-create");
  const replay = await create({ status_option_id: option.id }, "approved-on-create");
  const pending = await create({}, "pending-on-create");
  assert.equal(replay.data.task.id, custom.data.task.id);
  for (const result of [ordinary, custom, pending]) {
    assert.equal(result.status, 201);
    const taskId = result.data.task.id;
    const { rows } = await writer.query(`SELECT event_name, properties FROM product_events
      WHERE properties->>'task_id' = $1 AND event_name IN ('next_action_set', 'task_completed')
      ORDER BY event_name`, [taskId]);
    const properties = { project_id: project, task_id: taskId };
    const expected = [{ event_name: "next_action_set", properties }];
    if (result !== pending) expected.push({ event_name: "task_completed", properties });
    assert.deepEqual(rows, expected);
  }
})

test("task creation rejects invalid or foreign status options without creating a task", params, async t => {
  const { writer, project, options, call } = await fixture(t);
  const other = await fixture(t);
  const create = (input, actor = "owner") => call("POST", "/api/v1/tasks",
    { task: { project_id: project, title: "拒否", ...input } }, actor);
  for (const input of [
    { status_option_id: other.options.doing }, { status_option_id: "999999999999999999999" },
    { status_option_id: "bad" }, { status: "unknown" }, { status_option_id: options.ready, status: "approved" },
    { project_id: null, status_option_id: options.doing },
  ]) assert.equal((await create(input)).status, 422);
  assert.equal((await create({ status_option_id: options.doing }, "outsider")).status, 404);
  assert.equal((await writer.query("SELECT id FROM tasks WHERE project_id = $1 AND title = '拒否'", [project])).rowCount, 0);
})
