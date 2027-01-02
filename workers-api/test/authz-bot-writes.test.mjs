import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  makeAuthzDb,
  authzDbUrl,
  authzInitOnce,
  seedUser,
  seedProject,
  seedTask,
} from "./helpers/authz-db.mjs";
import {
  createBotConnection,
  revokeBotConnection,
  useBotConnection,
} from "../src/bot-connections.ts";
import { runBotWrite, BotWriteError } from "../src/bot-writes.ts";
import { queryBotTasks, taskReadSchema } from "../src/bot-reads.ts";
import { handleBotMcp } from "../src/bot-mcp.ts";
import { botPasskeysFixtureSql, seedBotPasskeyProof } from "./helpers/bot-connection-fixture.mjs";
import worker from "../src/index.ts";
const READY = !!authzDbUrl();
const file = (name) =>
  readFileSync(new URL(`../sql/${name}`, import.meta.url), "utf8");
const ddl = file("create-bot-writes-production.sql");
const roles = [
  "renote_workers_writer",
  "renote_prod_workers_writer",
  "workers_reader",
  "renote_prod_workers_reader",
  "anon",
  "authenticated",
  "service_role",
];
const setup = `DO $$ DECLARE r text; BEGIN FOREACH r IN ARRAY ARRAY[${roles.map((r) => `'${r}'`).join(",")}] LOOP
  IF to_regrole(r) IS NULL THEN EXECUTE format('CREATE ROLE %I NOLOGIN NOSUPERUSER NOBYPASSRLS',r); END IF; END LOOP; END $$;
  GRANT USAGE ON SCHEMA public TO ${roles.join(",")};
  GRANT SELECT ON users,withdrawn_users,withdrawal_storage_cleanups,projects,tasks,documents,project_status_options,task_status_events TO renote_workers_writer,renote_prod_workers_writer;
  GRANT INSERT(user_id,project_id,title,excerpt,source_task_id,document_type,document_kind,post_format,publication_status,generated_at,created_at,updated_at) ON documents TO renote_workers_writer,renote_prod_workers_writer;
  GRANT UPDATE(name) ON projects TO renote_workers_writer,renote_prod_workers_writer;
  GRANT UPDATE(title) ON documents TO renote_workers_writer,renote_prod_workers_writer;
  GRANT UPDATE(status,updated_at,project_status_option_id) ON tasks TO renote_workers_writer,renote_prod_workers_writer;
  GRANT INSERT(task_id,event_type,from_status,to_status,created_at,updated_at) ON task_status_events TO renote_workers_writer,renote_prod_workers_writer;
  GRANT USAGE,SELECT ON ALL SEQUENCES IN SCHEMA public TO renote_workers_writer,renote_prod_workers_writer;`;
async function fixture(t) {
  const { pool, client } = await makeAuthzDb();
  await authzInitOnce(
    client,
    "public._bot_writes_fixture",
    setup +
      file("product-events-lifecycle-production.sql") +
      file("create-bot-connections-production.sql") +
      ddl + botPasskeysFixtureSql,
  );
  const userId = await seedUser(client, "write_owner");
  const subject = (
    await client.query("SELECT supabase_id::text FROM users WHERE id=$1", [
      userId,
    ])
  ).rows[0].supabase_id;
  const session = {
    kind: "browser",
    subject,
    role: "authenticated",
    claims: {},
  };
  const scopes = [
    "tasks:read",
    "documents:draft:create",
    "tasks:status:update",
  ];
  const project = await seedProject(client, userId, "own");
  const task = await seedTask(client, userId, { projectId: project });
  await client.query("SET ROLE renote_prod_workers_writer");
  const input = {
    passkeyProof: await seedBotPasskeyProof(client, session),
    clientId: "write-client",
    providerGrantId: crypto.randomUUID(),
    scopes,
    expiresAt: new Date(Date.now() + 600000),
  };
  const id = await createBotConnection(client, session, input);
  const token = {
    subject,
    connectionId: id,
    clientId: input.clientId,
    providerGrantId: input.providerGrantId,
    issuer: "https://auth.example",
    resource: "https://worker.example/mcp",
    scopes,
    consentVersion: 1,
    expiresAt: Math.floor(Date.now() / 1000) + 300,
  };
  const call = async (
    tool,
    args,
    db = client,
    signal = new AbortController().signal,
  ) => {
    // Like the MCP SDK, translate a tool error inside the grant transaction;
    // commit the completed tool outcome, then surface the error to the caller.
    const outcome = await useBotConnection(
      db,
      token,
      [
        tool === "create_document_draft"
          ? "documents:draft:create"
          : "tasks:status:update",
      ],
      async (actor, c) => {
        try {
          return { result: await runBotWrite(c, actor, tool, args, crypto.randomUUID(), signal) };
        } catch (error) {
          if (error instanceof BotWriteError) return { error };
          throw error;
        }
      },
    );
    if (outcome.error) throw outcome.error;
    return outcome.result;
  };
  const version = async () =>
    useBotConnection(
      client,
      token,
      ["tasks:read"],
      async (actor, c) =>
        (await queryBotTasks(c, actor, taskReadSchema.parse({}))).items.find(
          (r) => r.id === task,
        ).version,
    );
  const admin = async (sql, args = []) => {
    await client.query("RESET ROLE");
    try {
      return await client.query(sql, args);
    } finally {
      await client.query("SET ROLE renote_prod_workers_writer");
    }
  };
  const read = async () =>
    (await admin("SELECT * FROM audit_logs WHERE actor_user_id=$1", [userId]))
      .rows;
  const receiptCount = async () =>
    Number(
      (
        await admin(
          "SELECT count(*) FROM bot_write_receipts WHERE connection_id=$1",
          [id],
        )
      ).rows[0].count,
    );
  t.after(async () => {
    await client.query("RESET ROLE");
    client.release();
  });
  return {
    pool,
    client,
    userId,
    subject,
    session,
    token,
    id,
    project,
    task,
    call,
    version,
    admin,
    read,
    receiptCount,
  };
}
function rpc(name, args) {
  const version = "2026-07-28";
  return new Request("https://worker.example/mcp", {
    method: "POST",
    headers: {
      authorization: "Bearer fixture",
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": version,
      "Mcp-Method": "tools/call",
      "Mcp-Name": name,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name,
        arguments: args,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": version,
          "io.modelcontextprotocol/clientInfo": {
            name: "writes",
            version: "1",
          },
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
    }),
  });
}
const draft = (project) => ({
  request_id: crypto.randomUUID(),
  project_id: project,
  title: "PRIVATE_TITLE",
  body: "PRIVATE_BODY",
});
const failure = (code) => (error) => error.code === code;

function writeEnv(f) {
  const url = new URL(authzDbUrl());
  url.searchParams.set("options", "-c role=renote_prod_workers_writer");
  return {
    MCP_ENABLED: "true", MCP_READ_ENABLED: "true", MCP_WRITE_ENABLED: "true",
    MCP_AUDIT_POLICY_APPROVED: "true", MCP_CURSOR_SECRET: crypto.randomUUID() + crypto.randomUUID(),
    MCP_PUBLIC_ORIGIN: "https://worker.example", BOT_OAUTH_ISSUER: "https://auth.example",
    BOT_AUTH: { async verifyAccessToken() { return f.token; } },
    HYPERDRIVE_WRITER: { connectionString: url.toString() },
    MCP_RATE_IP: { async limit() { return { success: true }; } },
    MCP_RATE_READ: { async limit() { return { success: true }; } },
    MCP_RATE_WRITE: { async limit() { return { success: true }; } },
  };
}
async function unchangedState(f, ids = [f.task], includeVersion = true) {
  return {
    tasks: (await f.admin("SELECT id::text,status,xmin::text,updated_at,approved_at FROM tasks WHERE id=ANY($1::bigint[]) ORDER BY id", [ids])).rows,
    version: includeVersion ? await f.version() : undefined,
    events: (await f.admin("SELECT count(*)::int AS n FROM task_status_events WHERE task_id=ANY($1::bigint[])", [ids])).rows[0].n,
    receipts: await f.receiptCount(),
    documents: (await f.admin("SELECT count(*)::int AS n FROM documents WHERE user_id=$1", [f.userId])).rows[0].n,
  };
}
function minimalDenied(row, f, action, type, id) {
  assert.equal(row.actor_user_id, f.userId);
  assert.equal(row.action, action);
  assert.equal(row.target_type, type);
  assert.equal(row.target_id, id);
  assert.equal(row.source, "api");
  assert.equal(row.result, "denied");
  assert.deepEqual(row.summary, { connection_id: f.id, changed: false, reason: "target_unavailable" });
  assert.doesNotMatch(JSON.stringify(row.summary), /from_status|to_status|PRIVATE_|email|token|expected_version/);
}

test("Bot writes: owner migration upgrades renamed legacy checks idempotently, preserving success rows and privileges", { skip: !READY }, async t => {
  const f = await fixture(t);
  await f.call("create_document_draft", draft(f.project));
  const success = await f.read();
  const protections = async () => (await f.admin(`SELECT relacl::text,relrowsecurity,
    (SELECT jsonb_agg(to_jsonb(p) ORDER BY policyname) FROM pg_policies p WHERE schemaname='public' AND tablename='audit_logs') AS policies
    FROM pg_class WHERE oid='public.audit_logs'::regclass`)).rows;
  const before = await protections();
  const auditChecks = async () => (await f.admin(`SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint
    WHERE conrelid='public.audit_logs'::regclass AND contype='c' ORDER BY pg_get_constraintdef(oid)`)).rows;
  const freshChecks = await auditChecks();
  const checks = (await f.admin(`SELECT c.conname FROM pg_constraint c JOIN pg_attribute a
    ON a.attrelid=c.conrelid AND a.attnum=ANY(c.conkey)
    WHERE c.conrelid='public.audit_logs'::regclass AND c.contype='c' AND a.attname IN ('summary','target_type')
    GROUP BY c.conname`)).rows;
  for (const c of checks) await f.admin(`ALTER TABLE public.audit_logs DROP CONSTRAINT "${c.conname.replaceAll('"', '""')}"`);
  await f.admin(`ALTER TABLE public.audit_logs
    ADD CONSTRAINT renamed_legacy_target CHECK (target_type IN ('document','task')),
    ADD CONSTRAINT renamed_legacy_summary CHECK (coalesce((jsonb_typeof(summary)='object'
      AND jsonb_typeof(summary->'connection_id')='string'
      AND (summary->>'connection_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      AND jsonb_typeof(summary->'changed')='boolean' AND summary ?& ARRAY['connection_id','changed']
      AND ((action='bot.document_draft_created' AND target_type='document' AND summary - ARRAY['connection_id','changed']='{}'::jsonb)
      OR (action='bot.task_status_changed' AND target_type='task' AND summary ?& ARRAY['from_status','to_status']
        AND summary->>'from_status' IN ('pending','in_progress') AND summary->>'to_status' IN ('pending','in_progress')
        AND summary - ARRAY['connection_id','changed','from_status','to_status']='{}'::jsonb))),false))`);
  const apply = async () => {
    await f.client.query("RESET ROLE");
    try { await f.client.query(file("audit-denied-bot-writes-production.sql")); }
    catch (error) { await f.client.query("ROLLBACK"); throw error; }
    finally { await f.client.query("SET ROLE renote_prod_workers_writer"); }
  };
  const missing = { request_id: crypto.randomUUID(), task_id: "9223372036854775807", expected_version: await f.version(), status: "pending" };
  await assert.rejects(f.call("set_task_status", missing), error => error.code === "23514");
  await apply();
  await apply();
  assert.deepEqual(await auditChecks(), freshChecks);
  assert.deepEqual(await protections(), before);
  assert.deepEqual(await f.read(), success);
  const insert = (action, type, summary, result = "denied") => useBotConnection(f.client, f.token, ["tasks:read"], (actor, db) => db.query(
    `INSERT INTO audit_logs(actor_user_id,action,target_type,target_id,summary,request_id,source,result)
     VALUES($1,$2,$3,1,$4,$5,'api',$6)`, [actor.userId, action, type, JSON.stringify(summary), crypto.randomUUID(), result]));
  const summary = { connection_id: f.id, changed: false, reason: "target_unavailable" };
  for (const [action, type] of [["bot.task_status_changed", "task"], ["bot.document_draft_created", "project"], ["bot.document_draft_created", "document"]]) {
    await insert(action, type, summary);
  }
  for (const bad of [{ ...summary, from_status: "PRIVATE_STATE" }, { ...summary, reason: "version_conflict" },
    { ...summary, title: "PRIVATE_TITLE" }, { ...summary, changed: true }]) {
    await assert.rejects(insert("bot.task_status_changed", "task", bad), error => error.code === "23514");
  }
  for (const [action, type] of [["bot.task_status_changed", "project"], ["bot.document_draft_created", "task"]]) {
    await assert.rejects(insert(action, type, summary), error => error.code === "23514");
  }
  await assert.rejects(insert("bot.task_status_changed", "task", { changed: false, reason: "target_unavailable" }), error => error.code === "42501");
  await assert.rejects(insert("bot.document_draft_created", "project", { connection_id: f.id, changed: true }, "success"), error => error.code === "23514");
  await f.call("set_task_status", { ...missing, request_id: crypto.randomUUID(), task_id: f.task });
  assert.equal((await f.read()).length, 5);
  await f.admin("ALTER TABLE audit_logs ADD CONSTRAINT unexpected_summary_check CHECK (jsonb_typeof(summary)='object')");
  try { await assert.rejects(apply(), /audit_logs CHECK constraints are ambiguous/); }
  finally { await f.admin("ALTER TABLE audit_logs DROP CONSTRAINT unexpected_summary_check"); }
  await apply();
});

test(
  "Bot writes: real writer draft is private; replay is permanent, scope checked, minimal, payload-bound and ownership rechecked",
  { skip: !READY },
  async (t) => {
    const f = await fixture(t);
    const input = draft(f.project);
    const first = await f.call("create_document_draft", input);
    assert.equal(first.status, "draft");
    assert.equal(first.href, `/documents/${first.id}`);
    assert.match(first.version, /^[0-9]+:.*\.\d{6}Z$/);
    assert.doesNotMatch(JSON.stringify(first), /PRIVATE_|user_id|subject/);
    assert.deepEqual(
      await f.call("create_document_draft", {
        body: input.body,
        title: input.title,
        project_id: input.project_id,
        request_id: input.request_id,
      }),
      first,
    );
    await assert.rejects(
      f.call("create_document_draft", { ...input, body: "different" }),
      failure("request_id_conflict"),
    );
    assert.equal((await f.read()).length, 1);
    assert.equal(await f.receiptCount(), 1);
    const row = (
      await f.admin(
        "SELECT document_type,document_kind,post_format,publication_status,slug,published_at,excerpt FROM documents WHERE id=$1",
        [first.id],
      )
    ).rows[0];
    assert.deepEqual(row, {
      document_type: "draft",
      document_kind: "knowledge",
      post_format: "article",
      publication_status: "draft",
      slug: null,
      published_at: null,
      excerpt: "PRIVATE_BODY",
    });
    const audit = await f.read();
    assert.doesNotMatch(JSON.stringify(audit), /PRIVATE_|email|subject|token/);
    assert.equal(audit[0].source, "api");
    await f.client.query("RESET ROLE");
    const other = await seedUser(f.client, "other");
    await f.client.query("SET ROLE renote_prod_workers_writer");
    await f.admin("UPDATE projects SET user_id=$1 WHERE id=$2", [
      other,
      f.project,
    ]);
    await assert.rejects(
      f.call("create_document_draft", input),
      failure("target_unavailable"),
    );
    assert.equal((await f.read()).length, 2);
  },
);

test(
  "Bot writes: exact version, safe status transition, immutable approval history and stale conflicts",
  { skip: !READY },
  async (t) => {
    const f = await fixture(t);
    await f.admin(
      "UPDATE tasks SET updated_at='2026-10-19 10:20:30.123456',revision_count=7,sections='[{\"heading\":\"private\"}]',approved_at='2026-10-18' WHERE id=$1",
      [f.task],
    );
    const before = await f.version();
    assert.match(before, /123456Z$/);
    const input = {
      request_id: crypto.randomUUID(),
      task_id: f.task,
      expected_version: before,
      status: "pending",
    };
    const changed = await f.call("set_task_status", input);
    assert.equal((await f.read()).length, 1);
    assert.notEqual(changed.version, before);
    assert.equal(changed.status, "pending");
    assert.deepEqual(await f.call("set_task_status", input), changed);
    assert.equal((await f.read()).length, 1);
    const replayState = await unchangedState(f);
    await assert.rejects(f.call("set_task_status", { ...input, status: "in_progress" }), failure("request_id_conflict"));
    assert.deepEqual(await unchangedState(f), replayState);
    assert.equal((await f.read()).length, 1);
    await assert.rejects(
      f.call("set_task_status", { ...input, request_id: crypto.randomUUID() }),
      failure("version_conflict"),
    );
    assert.equal((await f.read()).length, 1);
    const noop = await f.call("set_task_status", {
      ...input,
      expected_version: changed.version,
      request_id: crypto.randomUUID(),
    });
    assert.equal(noop.version, changed.version);
    const row = (
      await f.admin(
        "SELECT revision_count,sections,approved_at FROM tasks WHERE id=$1",
        [f.task],
      )
    ).rows[0];
    assert.equal(row.revision_count, 7);
    assert.ok(row.approved_at);
    assert.equal(row.sections[0].heading, "private");
    assert.equal(
      Number(
        (
          await f.admin(
            "SELECT count(*) FROM task_status_events WHERE task_id=$1",
            [f.task],
          )
        ).rows[0].count,
      ),
      1,
    );
    await f.admin("UPDATE tasks SET status='waiting_approval' WHERE id=$1", [
      f.task,
    ]);
    const protectedState = await unchangedState(f);
    await assert.rejects(
      f.call("set_task_status", {
        ...input,
        expected_version: await f.version(),
        request_id: crypto.randomUUID(),
      }),
      failure("status_not_allowed"),
    );
    assert.deepEqual(await unchangedState(f), protectedState);
    assert.equal((await f.read()).length, 2);
  },
);

test(
  "Bot writes: audit failure and receipt failure roll back mutation/history even when SDK swallows tool errors",
  { skip: !READY },
  async (t) => {
    const f = await fixture(t);
    for (const table of ["audit_logs", "bot_write_receipts"]) {
      await f.admin(
        `REVOKE INSERT ON ${table} FROM renote_prod_workers_writer`,
      );
      // Column grants must also be removed to actually fail the INSERT.
      const columns =
        table === "audit_logs"
          ? "actor_user_id,action,target_type,target_id,summary,request_id,source,result"
          : "connection_id,request_id,tool,fingerprint,target_id,status,version";
      await f.admin(
        `REVOKE INSERT(${columns}) ON ${table} FROM renote_prod_workers_writer`,
      );
      const url = new URL(authzDbUrl());
      url.searchParams.set("options", "-c role=renote_prod_workers_writer");
      const env = {
        MCP_ENABLED: "true", MCP_READ_ENABLED: "true",
        MCP_WRITE_ENABLED: "true",
        MCP_AUDIT_POLICY_APPROVED: "true",
        MCP_CURSOR_SECRET: crypto.randomUUID() + crypto.randomUUID(),
        MCP_PUBLIC_ORIGIN: "https://worker.example",
        BOT_OAUTH_ISSUER: "https://auth.example",
        BOT_AUTH: {
          async verifyAccessToken() {
            return f.token;
          },
        },
        HYPERDRIVE_WRITER: { connectionString: url.toString() },
        MCP_RATE_IP: {
          async limit() {
            return { success: true };
          },
        },
        MCP_RATE_READ: {
          async limit() {
            return { success: true };
          },
        },
        MCP_RATE_WRITE: {
          async limit() {
            return { success: true };
          },
        },
      };
      try {
        const response = await worker.fetch(
          rpc("create_document_draft", draft(f.project)),
          env,
        );
        assert.equal(response.status, 200);
        const body = await response.json();
        assert.equal(body.result.isError, true);
        assert.doesNotMatch(
          JSON.stringify(body),
          /PRIVATE_|permission denied|audit_logs/,
        );
        const status = await worker.fetch(
          rpc("set_task_status", {
            request_id: crypto.randomUUID(),
            task_id: f.task,
            expected_version: await f.version(),
            status: "pending",
          }),
          env,
        );
        assert.equal((await status.json()).result.isError, true);
        assert.equal(
          Number(
            (
              await f.admin("SELECT count(*) FROM documents WHERE user_id=$1", [
                f.userId,
              ])
            ).rows[0].count,
          ),
          0,
        );
        assert.equal(
          (await f.admin("SELECT status FROM tasks WHERE id=$1", [f.task]))
            .rows[0].status,
          "in_progress",
        );
        assert.equal(
          Number(
            (
              await f.admin(
                "SELECT count(*) FROM task_status_events WHERE task_id=$1",
                [f.task],
              )
            ).rows[0].count,
          ),
          0,
        );
        assert.equal(await f.receiptCount(), 0);
        assert.equal((await f.read()).length, 0);
      } finally {
        await f.admin(
          `GRANT INSERT(${columns}) ON ${table} TO renote_prod_workers_writer`,
        );
      }
    }
  },
);

test(
  "Bot writes: parallel duplicate creates once; parallel same-version updates have one winner",
  { skip: !READY },
  async (t) => {
    const f = await fixture(t);
    const second = await f.pool.connect();
    await second.query("SET ROLE renote_prod_workers_writer");
    t.after(async () => {
      await second.query("RESET ROLE");
      second.release();
    });
    const input = draft(f.project);
    const [a, b] = await Promise.all([
      f.call("create_document_draft", input),
      f.call("create_document_draft", input, second),
    ]);
    assert.deepEqual(a, b);
    assert.equal((await f.read()).length, 1);
    const version = await f.version();
    const status = () => ({
      request_id: crypto.randomUUID(),
      task_id: f.task,
      expected_version: version,
      status: "pending",
    });
    const results = await Promise.allSettled([
      f.call("set_task_status", status()),
      f.call("set_task_status", status(), second),
    ]);
    assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
    assert.equal(
      results.find((r) => r.status === "rejected").reason.code,
      "version_conflict",
    );
  },
);

test(
  "Bot writes: owner intersection excludes member access, missing targets, and cross-scope writes",
  { skip: !READY },
  async (t) => {
    const f = await fixture(t);
    await f.client.query("RESET ROLE");
    const other = await seedUser(f.client, "write_other");
    const foreign = await seedProject(f.client, other, "member", {
      memberIds: [f.userId],
    });
    const ownInForeign = await seedTask(f.client, f.userId, {
      projectId: foreign,
    });
    const foreignInOwn = await seedTask(f.client, other, {
      projectId: f.project,
    });
    await f.client.query("SET ROLE renote_prod_workers_writer");
    for (const project of [foreign, "9223372036854775807"])
      await assert.rejects(
        f.call("create_document_draft", draft(project)),
        failure("target_unavailable"),
      );
    for (const task_id of [ownInForeign, foreignInOwn, "9223372036854775807"])
      await assert.rejects(
        f.call("set_task_status", {
          request_id: crypto.randomUUID(),
          task_id,
          expected_version: "1:2026-10-19T00:00:00.000000Z",
          status: "pending",
        }),
        failure("target_unavailable"),
      );
    await assert.rejects(
      useBotConnection(f.client, f.token, ["tasks:read"], (actor, c) =>
        runBotWrite(
          c,
          { ...actor, scopes: ["tasks:read"] },
          "create_document_draft",
          draft(),
          crypto.randomUUID(),
          new AbortController().signal,
        ),
      ),
      /Unauthorized/,
    );
    assert.equal((await f.read()).length, 5);
  },
);

test(
  "Bot writes: revocation waits for in-flight write; subsequent writes and replays are unauthorized",
  { skip: !READY },
  async (t) => {
    const f = await fixture(t);
    const before = await unchangedState(f);
    const second = await f.pool.connect();
    const third = await f.pool.connect();
    const observer = await f.pool.connect();
    await second.query("SET ROLE renote_prod_workers_writer");
    await third.query("SET ROLE renote_prod_workers_writer");
    t.after(async () => {
      await second.query("RESET ROLE");
      await third.query("RESET ROLE");
      second.release();
      third.release();
      observer.release();
    });
    let entered, release;
    const ready = new Promise((r) => (entered = r));
    const gate = new Promise((r) => (release = r));
    const input = draft(f.project);
    const active = useBotConnection(
      f.client,
      f.token,
      ["documents:draft:create"],
      async (actor, c) => {
        const result = await runBotWrite(
          c,
          actor,
          "create_document_draft",
          input,
          crypto.randomUUID(),
          new AbortController().signal,
        );
        entered();
        await gate;
        return result;
      },
    );
    await ready;
    const pid = (await second.query("SELECT pg_backend_pid() pid")).rows[0].pid;
    const thirdPid = (await third.query("SELECT pg_backend_pid() pid")).rows[0].pid;
    const revoke = revokeBotConnection(second, f.session, f.id);
    let later, laterRan = false;
    try {
      let blocked = false;
      for (let n = 0; n < 100; n++) {
        blocked = (
          await observer.query(
            "SELECT EXISTS(SELECT 1 FROM pg_locks WHERE pid=$1 AND locktype='advisory' AND NOT granted) blocked",
            [pid],
          )
        ).rows[0].blocked;
        if (blocked) break;
        await new Promise((r) => setTimeout(r, 10));
      }
      assert.ok(blocked);
      later = useBotConnection(third, f.token, ["tasks:status:update"], async (actor, db) => {
        laterRan = true;
        return runBotWrite(db, actor, "set_task_status", {
          request_id: crypto.randomUUID(), task_id: f.task,
          expected_version: before.version, status: "pending",
        }, crypto.randomUUID(), new AbortController().signal);
      }).then(() => ({ ok: true }), error => ({ ok: false, error }));
      let queued = false;
      for (let n=0; n<100; n++) {
        queued = (await observer.query("SELECT $1::int=ANY(pg_blocking_pids($2)) queued", [pid, thirdPid])).rows[0].queued;
        if (queued) break;
        await new Promise(r => setTimeout(r, 10));
      }
      assert.equal(queued, true, "later write must queue behind the waiting revocation");
    } finally {
      release();
    }
    await active;
    await revoke;
    const outcome = await later;
    assert.equal(outcome.ok, false);
    assert.ok(outcome.error instanceof Error && (outcome.error.message === "Unauthorized" || outcome.error.code === "55P03"));
    assert.equal(laterRan, false);
    await assert.rejects(
      f.call("create_document_draft", input),
      /Unauthorized/,
    );
    await assert.rejects(
      f.call("create_document_draft", draft()),
      /Unauthorized/,
    );
    assert.equal((await f.read()).length, 1);
    // The revoked grant cannot read its version; admin xmin/updated_at still prove it did not change.
    const after = await unchangedState(f, [f.task], false);
    assert.deepEqual(after.tasks, before.tasks);
    assert.equal(after.events, before.events);
    assert.equal(after.documents, before.documents + 1);
    assert.equal(after.receipts, before.receipts + 1);
  },
);

test(
  "Bot writes: append-only audit/receipt grants, RLS and no-PII CHECK survive bootstrap reapplication",
  { skip: !READY },
  async (t) => {
    const f = await fixture(t);
    await f.call("create_document_draft", draft(f.project));
    await f.admin(
      "GRANT SELECT(summary),UPDATE(result) ON audit_logs TO PUBLIC; GRANT DELETE ON bot_write_receipts TO renote_prod_workers_writer",
    );
    await f.admin(ddl);
    await f.admin(ddl);
    for (const role of roles) {
      await f.client.query("RESET ROLE");
      await f.client.query(`SET ROLE ${role}`);
      for (const sql of [
        "SELECT * FROM audit_logs",
        "UPDATE audit_logs SET result='failed'",
        "DELETE FROM audit_logs",
        "TRUNCATE audit_logs",
        "UPDATE bot_write_receipts SET status='draft'",
        "DELETE FROM bot_write_receipts",
      ])
        await assert.rejects(
          f.client.query(sql),
          (error) => error.code === "42501",
        );
    }
    await f.client.query("RESET ROLE");
    await f.client.query("SET ROLE renote_prod_workers_writer");
    await f.admin(
      "CREATE POLICY fixture_broad_receipt ON bot_write_receipts FOR ALL TO renote_prod_workers_writer USING(true) WITH CHECK(true)",
    );
    assert.equal(
      (await f.client.query("SELECT * FROM bot_write_receipts")).rowCount,
      0,
    );
    await assert.rejects(
      useBotConnection(
        f.client,
        f.token,
        ["documents:draft:create"],
        async (actor, c) =>
          c.query(
            `INSERT INTO audit_logs(actor_user_id,action,target_type,target_id,summary,request_id,source,result) VALUES($1,'bot.document_draft_created','document',1,$2,$3,'api','success')`,
            [
              actor.userId,
              JSON.stringify({
                connection_id: f.id,
                changed: true,
                title: "PRIVATE_TITLE",
              }),
              crypto.randomUUID(),
            ],
          ),
      ),
      (error) => error.code === "23514",
    );
  },
);

for (const phase of [
  "INSERT INTO bot_write_receipts",
  "RELEASE SAVEPOINT bot_write",
])
  test(
    `Bot writes: abort after ${phase} before transport completion rolls back everything`,
    { skip: !READY },
    async (t) => {
      const f = await fixture(t);
      const controller = new AbortController();
      const env = {
        MCP_ENABLED: "true", MCP_READ_ENABLED: "true",
        MCP_WRITE_ENABLED: "true",
        MCP_AUDIT_POLICY_APPROVED: "true",
        MCP_CURSOR_SECRET: crypto.randomUUID() + crypto.randomUUID(),
        MCP_PUBLIC_ORIGIN: "https://worker.example",
        BOT_OAUTH_ISSUER: "https://auth.example",
        BOT_AUTH: {
          async verifyAccessToken() {
            return f.token;
          },
        },
        MCP_RATE_IP: {
          async limit() {
            return { success: true };
          },
        },
        MCP_RATE_READ: {
          async limit() {
            return { success: true };
          },
        },
        MCP_RATE_WRITE: {
          async limit() {
            return { success: true };
          },
        },
      };
      const request = new Request(
        rpc("create_document_draft", draft(f.project)),
        { signal: controller.signal },
      );
      const run = (_env, token, scopes, callback) =>
        useBotConnection(f.client, token, scopes, (actor, c) =>
          callback(actor, {
            async query(sql, args) {
              const result = await c.query(sql, args);
              if (sql.startsWith(phase)) controller.abort();
              return result;
            },
          }),
        );
      const response = await handleBotMcp(request, env, run);
      assert.equal(response.status, 503);
      assert.equal((await f.read()).length, 0);
      assert.equal(await f.receiptCount(), 0);
      assert.equal(
        Number(
          (
            await f.admin("SELECT count(*) FROM documents WHERE user_id=$1", [
              f.userId,
            ])
          ).rows[0].count,
        ),
        0,
      );
    },
  );

test(
  "Bot writes: successful MCP HTTP audit matches Worker request header; replay emits no new audit",
  { skip: !READY },
  async (t) => {
    const f = await fixture(t);
    const input = draft(f.project);
    const records = [];
    const original = console.info;
    console.info = (value) => records.push(JSON.parse(value));
    t.after(() => {
      console.info = original;
    });
    const env = {
      MCP_ENABLED: "true", MCP_READ_ENABLED: "true",
      MCP_WRITE_ENABLED: "true",
      MCP_AUDIT_POLICY_APPROVED: "true",
      MCP_CURSOR_SECRET: crypto.randomUUID() + crypto.randomUUID(),
      MCP_PUBLIC_ORIGIN: "https://worker.example",
      BOT_OAUTH_ISSUER: "https://auth.example",
      BOT_AUTH: {
        async verifyAccessToken() {
          return f.token;
        },
      },
      MCP_RATE_IP: {
        async limit() {
          return { success: true };
        },
      },
      MCP_RATE_READ: {
        async limit() {
          return { success: true };
        },
      },
      MCP_RATE_WRITE: {
        async limit() {
          return { success: true };
        },
      },
    };
    const run = (_env, token, scopes, callback) =>
      useBotConnection(f.client, token, scopes, callback);
    const first = await handleBotMcp(
      rpc("create_document_draft", input),
      env,
      run,
    );
    assert.equal(first.status, 200);
    const response = await first.json();
    assert.equal(response.result.isError, undefined);
    const result = JSON.parse(response.result.content[0].text);
    assert.equal(result.status, "draft");
    const [audit] = await f.read();
    assert.equal(audit.request_id, first.headers.get("x-request-id"));
    assert.deepEqual(records, [
      {
        event: "audit",
        action: "bot.document_draft_created",
        target_type: "document",
        result: "success",
        request_id: audit.request_id,
      },
    ]);
    const replay = await handleBotMcp(
      rpc("create_document_draft", input),
      env,
      run,
    );
    assert.deepEqual(
      JSON.parse((await replay.json()).result.content[0].text),
      result,
    );
    assert.notEqual(replay.headers.get("x-request-id"), audit.request_id);
    assert.equal(records.length, 1);
    assert.equal((await f.read()).length, 1);
  },
);

test('MCP global shutdown preserves authenticated manual Task transition and Document draft creation',{skip:!READY},async t=>{
  const f=await fixture(t);const {SignJWT}=await import('jose');
  // Existing production REST privileges; the Bot-only fixture otherwise grants fewer columns.
  await f.admin('GRANT SELECT ON project_memberships,memos,memo_shares,memo_channels,channels,channel_memberships TO renote_prod_workers_writer; GRANT UPDATE(approved_at) ON tasks TO renote_prod_workers_writer; GRANT INSERT(slide_url,tags,ship_on) ON documents TO renote_prod_workers_writer; GRANT INSERT(user_id,anonymous_id,event_name,occurred_at,surface,properties,created_at) ON product_events TO renote_prod_workers_writer');
  const secret=crypto.randomUUID()+crypto.randomUUID();const supabase='https://fixture.supabase.co';
  const jwt=await new SignJWT({role:'authenticated'}).setProtectedHeader({alg:'HS256'}).setSubject(f.subject).setIssuer(supabase+'/auth/v1').setAudience('authenticated').setExpirationTime('5m').sign(new TextEncoder().encode(secret));
  const url=new URL(authzDbUrl());url.searchParams.set('options','-c role=renote_prod_workers_writer');
  const env={MCP_ENABLED:'false',MCP_READ_ENABLED:'false',MCP_WRITE_ENABLED:'false',SUPABASE_URL:supabase,SUPABASE_JWT_SECRET:secret,HYPERDRIVE_WRITER:{connectionString:url.toString()},HYPERDRIVE:{connectionString:url.toString()}};
  const call=(path,method,body)=>worker.fetch(new Request('https://worker.example'+path,{method,headers:{authorization:'Bearer '+jwt,'content-type':'application/json'},body:JSON.stringify(body)}),env);
  const transition=await call(`/api/v1/tasks/${f.task}/transition`,'PATCH',{status:'pending'});assert.equal(transition.status,200,await transition.clone().text());assert.equal((await transition.json()).task.status,'pending');
  const document=await call('/api/v1/documents','POST',{document:{project_id:f.project,title:'Manual draft',excerpt:'Manual content'}});assert.equal(document.status,201,await document.clone().text());assert.equal((await document.json()).document.publication_status,'draft');
  assert.equal((await f.read()).length,0);assert.equal(await f.receiptCount(),0);
});

test('MCP read shutdown preserves an authorized write without a cursor secret',{skip:!READY},async t=>{
  const f=await fixture(t);
  const env={MCP_ENABLED:'true',MCP_READ_ENABLED:'false',MCP_WRITE_ENABLED:'true',MCP_AUDIT_POLICY_APPROVED:'true',MCP_PUBLIC_ORIGIN:'https://worker.example',BOT_OAUTH_ISSUER:'https://auth.example',BOT_AUTH:{async verifyAccessToken(){return f.token;}},MCP_RATE_IP:{async limit(){return{success:true};}},MCP_RATE_READ:{async limit(){return{success:true};}},MCP_RATE_WRITE:{async limit(){return{success:true};}}};
  const run=(_env,token,scopes,callback)=>useBotConnection(f.client,token,scopes,callback);
  const response=await handleBotMcp(rpc('create_document_draft',draft(f.project)),env,run);assert.equal(response.status,200);const result=await response.json();assert.equal(result.result.isError,undefined);assert.equal(JSON.parse(result.result.content[0].text).status,'draft');assert.equal((await f.read()).length,1);
});

test("Bot writes: approval/publication status and fields fail directly and over MCP without mutation or audit", { skip: !READY }, async t => {
  const f = await fixture(t);
  await f.admin("UPDATE tasks SET approved_at='2026-10-18' WHERE id=$1", [f.task]);
  const valid = { request_id: crypto.randomUUID(), task_id: f.task, expected_version: await f.version(), status: "pending" };
  const cases = [
    ...["approved", "published", "waiting_approval"].map(status => ["set_task_status", { ...valid, status }]),
    ...Object.entries({ approved_at: "PRIVATE_DATE", publish: true, published: true, publication_status: "published" })
      .map(([key, value]) => ["set_task_status", { ...valid, [key]: value }]),
    ["create_document_draft", { ...draft(f.project), publication_status: "published" }],
    ["create_document_draft", { ...draft(f.project), publish: true }],
  ];
  const before = await unchangedState(f);
  const run = (_env, token, scopes, callback) => useBotConnection(f.client, token, scopes, callback);
  for (const [tool, input] of cases) {
    await assert.rejects(f.call(tool, input), error => error.name === "ZodError");
    const response = await handleBotMcp(rpc(tool, input), writeEnv(f), run);
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.result?.isError, true);
    assert.deepEqual(await unchangedState(f), before);
    assert.equal((await f.read()).length, 0);
  }
  for (const switches of [{ MCP_WRITE_ENABLED: "false" }, { MCP_ENABLED: "false" }]) {
    const response = await handleBotMcp(rpc("set_task_status", valid), { ...writeEnv(f), ...switches }, run);
    assert.equal(response.status, 503);
    assert.deepEqual(await unchangedState(f), before);
    assert.equal((await f.read()).length, 0);
  }
});

test("Bot writes: target denials commit exactly one minimal audit and preserve all target state", { skip: !READY }, async t => {
  const f = await fixture(t);
  await f.client.query("RESET ROLE");
  const other = await seedUser(f.client, "private_other");
  const foreign = await seedProject(f.client, other, "PRIVATE_project", { memberIds: [f.userId] });
  const ownInForeign = await seedTask(f.client, f.userId, { projectId: foreign });
  const foreignInOwn = await seedTask(f.client, other, { projectId: f.project });
  await f.client.query("SET ROLE renote_prod_workers_writer");
  const ids = [f.task, ownInForeign, foreignInOwn];
  const before = await unchangedState(f, ids);
  const cases = [
    ...[ownInForeign, foreignInOwn, "9223372036854775807"].map(id => ["set_task_status", {
      request_id: crypto.randomUUID(), task_id: id, expected_version: before.version, status: "pending",
    }, "bot.task_status_changed", "task", id]),
    ...[foreign, "9223372036854775807"].map(id => ["create_document_draft", draft(id), "bot.document_draft_created", "project", id]),
  ];
  let count = 0;
  for (const [tool, input, action, type, id] of cases) {
    await assert.rejects(f.call(tool, input), failure("target_unavailable"));
    const rows = await f.read();
    assert.equal(rows.length, ++count);
    minimalDenied(rows.find(row => row.target_type === type && row.target_id === id), f, action, type, id);
    assert.deepEqual(await unchangedState(f, ids), before);
  }
});

test("Bot writes: unavailable replay Document is audited as document, not the allowed Project", { skip: !READY }, async t => {
  const f = await fixture(t);
  const input = draft(f.project);
  const result = await f.call("create_document_draft", input);
  await f.client.query("RESET ROLE");
  const other = await seedUser(f.client, "replay_owner");
  await f.client.query("SET ROLE renote_prod_workers_writer");
  await f.admin("UPDATE documents SET user_id=$1 WHERE id=$2", [other, result.id]);
  const before = await unchangedState(f);
  await assert.rejects(f.call("create_document_draft", input), failure("target_unavailable"));
  const rows = await f.read();
  assert.equal(rows.length, 2);
  minimalDenied(rows.find(row => row.result === "denied"), f, "bot.document_draft_created", "document", result.id);
  assert.deepEqual(await unchangedState(f), before);
});

test("Bot writes: denied MCP audit commits before a minimal correlated log; failed INSERT stays generic and changes nothing", { skip: !READY }, async t => {
  const f = await fixture(t);
  const input = { request_id: crypto.randomUUID(), task_id: "9223372036854775807", expected_version: await f.version(), status: "pending" };
  const before = await unchangedState(f);
  const records = [], original = console.info;
  console.info = value => records.push(JSON.parse(value));
  t.after(() => { console.info = original; });
  const response = await worker.fetch(rpc("set_task_status", input), writeEnv(f));
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.result.isError, true);
  assert.match(JSON.stringify(body), /target_unavailable/);
  const [row] = await f.read();
  assert.equal((await f.read()).length, 1);
  minimalDenied(row, f, "bot.task_status_changed", "task", input.task_id);
  assert.equal(row.request_id, response.headers.get("x-request-id"));
  assert.deepEqual(records, [{ event: "audit", action: row.action, target_type: "task", result: "denied", request_id: row.request_id }]);
  assert.doesNotMatch(JSON.stringify(records), /PRIVATE_|email|token|connection_id|target_id|from_status|to_status/);
  assert.deepEqual(await unchangedState(f), before);
  const rolledBack = await handleBotMcp(rpc("set_task_status", input), writeEnv(f), (_env, token, scopes, callback) =>
    useBotConnection(f.client, token, scopes, async (actor, db) => {
      await callback(actor, db);
      throw new Error("fixture outer transaction failure");
    }));
  assert.equal(rolledBack.status, 503);
  assert.equal((await f.read()).length, 1);
  assert.equal(records.length, 1);
  const columns = "actor_user_id,action,target_type,target_id,summary,request_id,source,result";
  await f.admin(`REVOKE INSERT(${columns}) ON audit_logs FROM renote_prod_workers_writer`);
  try {
    await assert.rejects(f.call("set_task_status", input), error => error.code === "42501");
    const failed = await worker.fetch(rpc("set_task_status", input), writeEnv(f));
    const result = await failed.json();
    assert.equal(result.result.isError, true);
    assert.doesNotMatch(JSON.stringify(result), /target_unavailable|permission|audit_logs|PRIVATE_/);
    assert.equal((await f.read()).length, 1);
    assert.equal(records.length, 1);
    assert.deepEqual(await unchangedState(f), before);
  } finally { await f.admin(`GRANT INSERT(${columns}) ON audit_logs TO renote_prod_workers_writer`); }
});
