import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Client } from "pg";
import test from "node:test";
import { makeAuthzDb, authzDbUrl, authzInitOnce, seedUser, seedProject, seedTask } from "./helpers/authz-db.mjs";
import { createBotConnection, revokeBotConnection, useBotConnection } from "../src/bot-connections.ts";
import { botPasskeysFixtureSql, seedBotPasskeyProof } from "./helpers/bot-connection-fixture.mjs";
import worker from "../src/index.ts";
import { AuthenticationError } from "../src/auth.ts";
import { deleteAccount, markWithdrawalStarted } from "../src/account-writes.ts";

const READY = Boolean(authzDbUrl());
const sql = readFileSync(new URL("../sql/create-bot-connections-production.sql", import.meta.url), "utf8");
const lifecycle = readFileSync(new URL("../sql/product-events-lifecycle-production.sql", import.meta.url), "utf8");
const writers = ["renote_workers_writer", "renote_prod_workers_writer"];
const deniedRoles = ["anon", "authenticated", "service_role", "workers_reader", "renote_prod_workers_reader"];
const setup = `DO $$ DECLARE r text; BEGIN FOREACH r IN ARRAY ARRAY[${[...writers, ...deniedRoles].map(r => `'${r}'`).join(",")}]
  LOOP IF to_regrole(r) IS NULL THEN EXECUTE format('CREATE ROLE %I NOLOGIN NOSUPERUSER NOBYPASSRLS',r); END IF; END LOOP; END $$;
  GRANT USAGE ON SCHEMA public TO ${[...writers, ...deniedRoles].join(",")};
  GRANT SELECT ON public.users, public.withdrawn_users, public.withdrawal_storage_cleanups TO ${writers.join(",")};`;

async function context(t) {
  const { pool, client } = await makeAuthzDb();
  await authzInitOnce(client, "public._bot_fixture", setup + "\n" + lifecycle + "\n" + sql + "\n" + botPasskeysFixtureSql);
  const userId = await seedUser(client, "bot_owner");
  const subject = (await client.query("SELECT supabase_id::text FROM users WHERE id=$1", [userId])).rows[0].supabase_id;
  const session = { kind: "browser", subject, role: "authenticated", claims: {} };
  const input = { clientId: "fixture-client", providerGrantId: crypto.randomUUID(), scopes: ["tasks:read"], expiresAt: new Date(Date.now() + 600000) };
  await client.query("SET ROLE renote_prod_workers_writer");
  input.passkeyProof = await seedBotPasskeyProof(client, session);
  const id = await createBotConnection(client, session, input);
  const token = { subject, connectionId: id, clientId: input.clientId, providerGrantId: input.providerGrantId,
    issuer: "https://auth.example", resource: "https://worker.example/mcp", scopes: ["tasks:read"],
    consentVersion: 1, expiresAt: Math.floor(Date.now() / 1000) + 300 };
  t.after(async () => { await client.query("RESET ROLE"); client.release(); });
  return { pool, client, userId, session, token, id, proof: input.passkeyProof };
}

test("bot grant: real writer sees only its subject; reader/API roles and privilege escalation are denied", { skip: !READY }, async t => {
  const { client, session, id } = await context(t);
  await client.query("RESET ROLE");
  const otherId = await seedUser(client, "bot_other");
  const otherSubject = (await client.query("SELECT supabase_id::text FROM users WHERE id=$1", [otherId])).rows[0].supabase_id;
  for (const role of writers) {
    await client.query(`SET ROLE ${role}`);
    await client.query("BEGIN");
    await client.query("SELECT set_config('renote.bot_subject',$1,true)", [otherSubject]);
    assert.equal((await client.query("SELECT id FROM bot_connections WHERE id=$1", [id])).rowCount, 0);
    await client.query("COMMIT");
    await client.query("RESET ROLE");
  }
  await client.query("SET ROLE renote_prod_workers_writer");
  await client.query("BEGIN");
  await client.query("SELECT set_config('renote.bot_subject',$1,true)", [session.subject]);
  assert.equal((await client.query("SELECT id FROM bot_connections WHERE id=$1", [id])).rowCount, 1);
  await client.query("COMMIT");
  // Missing subject context fails closed, even with the writer's SELECT privilege.
  assert.equal((await client.query("SELECT id FROM bot_connections WHERE id=$1", [id])).rowCount, 0);
  for (const statement of ["UPDATE bot_connections SET scopes=ARRAY['resume:read'] WHERE id=$1", "DELETE FROM bot_connections WHERE id=$1"]) {
    await assert.rejects(client.query(statement, [id]), error => error.code === "42501");
  }
  await client.query("RESET ROLE");
  for (const role of deniedRoles) {
    await client.query(`SET ROLE ${role}`);
    await assert.rejects(client.query("SELECT id FROM bot_connections"), error => error.code === "42501");
    await client.query("RESET ROLE");
  }
});

test("a later connection does not change an existing connection expiry", { skip: !READY }, async t => {
  const { client, session, id, proof } = await context(t);
  await client.query("RESET ROLE");
  const before = (await client.query("SELECT expires_at FROM bot_connections WHERE id=$1", [id])).rows[0].expires_at;
  await client.query("SET ROLE renote_prod_workers_writer");
  const second = await createBotConnection(client, session, {
    clientId: "fixture-client",
    providerGrantId: crypto.randomUUID(),
    scopes: ["tasks:read"],
    expiresAt: new Date(Date.now() + 86400000),
    passkeyProof: proof,
  });
  await client.query("RESET ROLE");
  const stored = (await client.query("SELECT id::text, expires_at FROM bot_connections WHERE id = ANY($1::uuid[])", [[id, second]])).rows;
  const first = stored.find(row => row.id === id);
  const created = stored.find(row => row.id === second);
  assert.equal(new Date(first.expires_at).getTime(), new Date(before).getTime());
  assert.notEqual(new Date(created.expires_at).getTime(), new Date(before).getTime());
  await client.query("SET ROLE renote_prod_workers_writer");
  await assert.rejects(
    client.query("UPDATE bot_connections SET expires_at = clock_timestamp() + interval '30 days' WHERE id=$1", [id]),
    error => error.code === "42501",
  );
  await client.query("RESET ROLE");
  assert.equal(new Date((await client.query("SELECT expires_at FROM bot_connections WHERE id=$1", [id])).rows[0].expires_at).getTime(), new Date(before).getTime());
});

test("bot grant: every call checks expiry, revocation, subject, client, provider grant, consent and scope", { skip: !READY }, async t => {
  const { client, token, session, id } = await context(t);
  const call = value => useBotConnection(client, value, ["tasks:read"], async actor => actor);
  assert.equal((await call(token)).kind, "bot");
  for (const changed of [{ subject: crypto.randomUUID() }, { clientId: "another-client" },
    { providerGrantId: "another-grant" }, { consentVersion: 2 }, { connectionId: crypto.randomUUID() },
    { expiresAt: 1 }, { scopes: ["resume:read"] }]) {
    await assert.rejects(call({ ...token, ...changed }), AuthenticationError);
  }
  // A token's additional scope cannot widen the SQL grant.
  await assert.rejects(useBotConnection(client, { ...token, scopes: ["tasks:read", "resume:read"] }, ["resume:read"], async () => true), AuthenticationError);
  await revokeBotConnection(client, session, id);
  await assert.rejects(call(token), AuthenticationError);
  await client.query("BEGIN");
  await client.query("SELECT set_config('renote.bot_subject',$1,true)", [session.subject]);
  assert.equal((await client.query("UPDATE bot_connections SET revoked_at=NULL WHERE id=$1", [id])).rowCount, 0);
  await client.query("COMMIT");
  await client.query("RESET ROLE");
  await client.query("UPDATE bot_connections SET revoked_at=NULL,authorized_at=clock_timestamp()-interval '1 hour',expires_at=clock_timestamp()-interval '1 minute' WHERE id=$1", [id]);
  await client.query("SET ROLE renote_prod_workers_writer");
  await assert.rejects(call(token), AuthenticationError);
});

test("bot grant: withdrawal cascades grants and no missing/recreated account is auto-provisioned", { skip: !READY }, async t => {
  const { pool, client, session, token, id, proof } = await context(t);
  const unrelated = await pool.connect();
  t.after(() => unrelated.release());
  await client.query("RESET ROLE");
  assert.equal((await client.query("SELECT id FROM users WHERE supabase_id=$1::uuid", [session.subject])).rowCount, 1);
  const changes = await Promise.allSettled([
    seedUser(unrelated, "bot_parallel"),
    deleteAccount(client, session.subject),
  ]);
  // Settle both queries before a failure can release either connection.
  for (const change of changes) {
    if (change.status === "rejected") throw change.reason;
  }
  const unrelatedUserId = changes[0].value;
  assert.equal((await client.query("SELECT id FROM bot_connections WHERE id=$1", [id])).rowCount, 0);
  await client.query("SET ROLE renote_prod_workers_writer");
  await assert.rejects(useBotConnection(client, token, ["tasks:read"], async () => true), AuthenticationError);
  await assert.rejects(createBotConnection(client, session, { clientId: "fixture", providerGrantId: crypto.randomUUID(), scopes: ["tasks:read"], expiresAt: new Date(Date.now()+60000), passkeyProof: proof }), AuthenticationError);
  await client.query("RESET ROLE");
  // Other files seed users concurrently; check only this account's absence.
  assert.equal((await client.query("SELECT id FROM users WHERE supabase_id=$1::uuid", [session.subject])).rowCount, 0);
  assert.equal((await client.query("SELECT id FROM users WHERE id=$1::bigint", [unrelatedUserId])).rowCount, 1);
  const newUser = await seedUser(client, "bot_rejoined");
  const newSubject = (await client.query("SELECT supabase_id::text FROM users WHERE id=$1", [newUser])).rows[0].supabase_id;
  await client.query("SET ROLE renote_prod_workers_writer");
  await assert.rejects(useBotConnection(client, { ...token, subject: newSubject }, ["tasks:read"], async () => true), AuthenticationError);
});

test("bot grant: withdrawal-in-progress blocks existing credentials and new grants", { skip: !READY }, async t => {
  const { client, token, session, proof } = await context(t);
  await client.query("RESET ROLE");
  await markWithdrawalStarted(client, session.subject);
  await client.query("SET ROLE renote_prod_workers_writer");
  await assert.rejects(useBotConnection(client, token, ["tasks:read"], async () => true), AuthenticationError);
  await assert.rejects(createBotConnection(client, session, { clientId: "fixture", providerGrantId: crypto.randomUUID(), scopes: ["tasks:read"], expiresAt: new Date(Date.now()+60000), passkeyProof: proof }), AuthenticationError);
});

test("bot grant: bootstrap removes table/column overgrants and survives broad hardening policies", { skip: !READY }, async t => {
  const { client, token } = await context(t);
  await client.query("RESET ROLE");
  await client.query("GRANT SELECT(client_id) ON bot_connections TO authenticated, PUBLIC");
  await client.query("GRANT UPDATE(scopes), DELETE ON bot_connections TO renote_prod_workers_writer");
  await client.query(sql);
  await client.query(sql);
  for (const role of deniedRoles) {
    assert.equal((await client.query("SELECT has_column_privilege($1,'public.bot_connections','client_id','SELECT') allowed", [role])).rows[0].allowed, false);
  }
  assert.equal((await client.query("SELECT has_column_privilege('renote_prod_workers_writer','bot_connections','scopes','UPDATE') allowed")).rows[0].allowed, false);
  await client.query("DROP POLICY IF EXISTS bot_fixture_broad ON bot_connections");
  await client.query("CREATE POLICY bot_fixture_broad ON bot_connections FOR ALL TO renote_prod_workers_writer USING(true) WITH CHECK(true)");
  await client.query("SET ROLE renote_prod_workers_writer");
  assert.equal((await client.query("SELECT id FROM bot_connections")).rowCount, 0);
  assert.equal((await useBotConnection(client, token, ["tasks:read"], async actor => actor)).kind, "bot");
});

for (const pipeline of [false,true]) test("bot grant: revocation waits for in-flight transaction, then every later call fails, pipeline="+pipeline, { skip: !READY }, async t => {
  const { pool, client, token, session, id } = await context(t);
  const second = await pool.connect();
  const third = new Client({connectionString:authzDbUrl(),pipeline});
  await third.connect();
  const observer = await pool.connect();
  t.after(async () => { await second.query("RESET ROLE"); await third.end(); second.release(); observer.release(); });
  await second.query("SET ROLE renote_prod_workers_writer");
  await third.query("SET ROLE renote_prod_workers_writer");
  const pid = (await second.query("SELECT pg_backend_pid() pid")).rows[0].pid;
  const thirdPid = (await third.query("SELECT pg_backend_pid() pid")).rows[0].pid;
  let release;
  let entered;
  const gate = new Promise(resolve => { release = resolve; });
  const ready = new Promise(resolve => { entered = resolve; });
  const active = useBotConnection(client, token, ["tasks:read"], async () => { entered(); await gate; });
  await ready;
  const revoke = revokeBotConnection(second, session, id);
  let later, laterRan = false;
  try {
    let blocked = false;
    for (let i=0; i<100; i++) {
      blocked = (await observer.query("SELECT EXISTS(SELECT 1 FROM pg_locks WHERE pid=$1 AND locktype='advisory' AND NOT granted) blocked", [pid])).rows[0].blocked;
      if (blocked) break;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.equal(blocked, true);
    later = useBotConnection(third, token, ["tasks:read"], async () => { laterRan = true; })
      .then(() => ({ ok: true }), error => ({ ok: false, error }));
    let queued = false;
    for (let i=0; i<100; i++) {
      queued = (await observer.query("SELECT $1::int=ANY(pg_blocking_pids($2)) queued", [pid, thirdPid])).rows[0].queued;
      if (queued) break;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.equal(queued, true, "later read must queue behind the waiting revocation");
  } finally { release(); }
  await active;
  await revoke;
  const outcome = await later;
  assert.equal(outcome.ok, false);
  assert.ok(outcome.error instanceof AuthenticationError || outcome.error.code === "55P03");
  assert.equal(laterRan, false);
  await second.query("RESET ROLE");
  await assert.rejects(useBotConnection(client, token, ["tasks:read"], async () => true), AuthenticationError);
});


test("Bot MCP HTTP joins real SQL grant with owner-only DTO, cursor, scope and revocation", { skip: !READY }, async t => {
  const {client,session,token,id}=await context(t);
  await client.query("RESET ROLE");
  await client.query("GRANT SELECT ON users,projects,tasks,documents,memos TO renote_prod_workers_writer");
  const userId=(await client.query("SELECT id::text FROM users WHERE supabase_id=$1",[session.subject])).rows[0].id;
  const project=await seedProject(client,userId,'HTTP owned');
  await seedTask(client,userId,{projectId:project,title:'own first'});
  await seedTask(client,userId,{title:'own second'});
  const other=await seedUser(client,'http_other');
  await seedTask(client,other,{projectId:project,title:'PRIVATE_HTTP_TASK'});
  const url=new URL(authzDbUrl());url.searchParams.set('options','-c role=renote_prod_workers_writer');
  const env={MCP_ENABLED: "true", MCP_READ_ENABLED:'true',MCP_CURSOR_SECRET:crypto.randomUUID() + crypto.randomUUID(),
    MCP_PUBLIC_ORIGIN:'https://worker.example',BOT_OAUTH_ISSUER:'https://auth.example',
    BOT_AUTH:{async verifyAccessToken(){return token;}},HYPERDRIVE_WRITER:{connectionString:url.toString()},
    MCP_RATE_IP:{async limit(){return {success:true};}},MCP_RATE_READ:{async limit(){return {success:true};}}};
  const call=async(name,args={})=>{
    const method='tools/call';const version='2026-07-28';
    return worker.fetch(new Request('https://worker.example/mcp',{method:'POST',headers:{
      authorization:'Bearer opaque-fixture','content-type':'application/json',accept:'application/json, text/event-stream',
      'MCP-Protocol-Version':version,'Mcp-Method':method,'Mcp-Name':name},body:JSON.stringify({jsonrpc:'2.0',id:1,method,
      params:{name,arguments:args,_meta:{'io.modelcontextprotocol/protocolVersion':version,
        'io.modelcontextprotocol/clientInfo':{name:'real-db-fixture',version:'1'},'io.modelcontextprotocol/clientCapabilities':{}}}})}),env);
  };
  const response=await call('list_tasks',{limit:1});assert.equal(response.status,200);
  const result=JSON.parse((await response.json()).result.content[0].text);
  assert.equal(result.items.length,1);assert.ok(result.next_cursor);
  const next=await call('list_tasks',{limit:1,cursor:result.next_cursor});assert.equal(next.status,200);
  const page=JSON.parse((await next.json()).result.content[0].text);
  assert.equal(page.items.length,1);assert.equal(page.next_cursor,null);assert.notEqual(page.items[0].id,result.items[0].id);
  assert.doesNotMatch(JSON.stringify([result,page]),/PRIVATE_HTTP_TASK|supabase_subject|client_id|memo_text/);
  const denied=await call('get_resume_cards');const missing=await denied.json();assert.ok(missing.error||missing.result?.isError);
  await client.query("SET ROLE renote_prod_workers_writer");
  await revokeBotConnection(client,session,id);
  assert.equal((await call('list_tasks')).status,401);
});
