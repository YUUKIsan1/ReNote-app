import assert from "node:assert/strict";
import test from "node:test";
import { SignJWT } from "jose";
import worker from "../src/index.ts";
import { handleBotRequests } from "../src/bot-request-http.ts";
import { BotRequestError } from "../src/bot-requests.ts";
import { canRetryWake, wakeMessage } from "../../frontend/src/lib/bot/requests.ts";

const secret = crypto.randomUUID() + crypto.randomUUID();
const env = {
  SUPABASE_URL: "https://fixture.supabase.co",
  SUPABASE_JWT_SECRET: secret,
  FRONTEND_URLS: "https://app.example",
  MCP_ENABLED: "true",
  BOT_OAUTH_ENABLED: "true",
  OAUTH_KV: {},
  BOT_OAUTH_RATE: { limit: async () => ({ success: true }) },
  BOT_OAUTH_STATE: {},
  HYPERDRIVE_WRITER: { connectionString: "postgres://fixture" },
};
async function jwt(subject = crypto.randomUUID()) {
  return new SignJWT({ role: "authenticated" })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(subject)
    .setIssuer(env.SUPABASE_URL + "/auth/v1")
    .setAudience("authenticated")
    .setExpirationTime("5m")
    .sign(new TextEncoder().encode(secret));
}

test("request routes stay hidden unless the UI flag is exactly true", async () => {
  for (const flag of [undefined, "false", "TRUE"]) {
    const response = await worker.fetch(new Request("https://api.example/api/v1/bot/requests", { headers: { authorization: `Bearer ${await jwt()}` } }), { ...env, BOT_REQUESTS_UI_ENABLED: flag });
    assert.equal(response.status, 404);
    assert.equal(await response.text().then(text => text.includes("postgres")), false);
  }
});

test("a source history requires both source fields and nothing else", async () => {
  const headers = { authorization: `Bearer ${await jwt()}` };
  const enabled = { ...env, BOT_REQUESTS_UI_ENABLED: "true" };
  for (const path of [
    "/api/v1/bot/requests?source_kind=task",
    "/api/v1/bot/requests?source_id=1",
    "/api/v1/bot/requests?source_kind=task&source_id=0",
    "/api/v1/bot/requests?source_kind=note&source_id=1",
    "/api/v1/bot/requests?source_kind=task&source_id=1&extra=1",
  ]) {
    const response = await worker.fetch(new Request(`https://api.example${path}`, { headers }), enabled);
    assert.equal(response.status, 400, path);
  }
});

test("an enabled request route still requires a browser session", async () => {
  const response = await worker.fetch(new Request("https://api.example/api/v1/bot/requests"), { ...env, BOT_REQUESTS_UI_ENABLED: "true" });
  assert.equal(response.status, 401);
  assert.equal(response.headers.get("cache-control"), "no-store");
});

const enabled = { ...env, BOT_REQUESTS_UI_ENABLED: "true", BOT_REQUEST_ASSIGNEES_ENABLED: "true" };
async function assigneeRequest(method, extra = {}) {
  return new Request("https://api.example/api/v1/bot/requests/assignees", {
    method,
    headers: {
      authorization: `Bearer ${await jwt()}`,
      origin: "https://app.example",
      "content-type": "application/json",
      ...extra.headers,
    },
    body: method === "GET" || method === "HEAD" ? undefined : (extra.body ?? JSON.stringify({ slot: "grok", connection_id: crypto.randomUUID() })),
  });
}

test("assignee binding stays hidden unless its flag is exactly true", async () => {
  const response = await handleBotRequests(await assigneeRequest("PUT"), { ...enabled, BOT_REQUEST_ASSIGNEES_ENABLED: undefined });
  assert.equal(response.status, 404);
  assert.equal((await response.json()).error.code, "not_found");
});

test("assignee binding rejects a bad origin, method, content type, and oversized body before the database", async () => {
  const wrongOrigin = await handleBotRequests(await assigneeRequest("PUT", { headers: { origin: "https://evil.example" } }), enabled);
  assert.equal(wrongOrigin.status, 400);
  const get = await handleBotRequests(await assigneeRequest("DELETE"), enabled);
  assert.equal(get.status, 400);
  const text = await handleBotRequests(await assigneeRequest("PUT", { headers: { "content-type": "text/plain" } }), enabled);
  assert.equal(text.status, 400);
  const large = await handleBotRequests(await assigneeRequest("PUT", { body: "x".repeat(1025) }), enabled);
  assert.equal(large.status, 413);
});

test("a pending request response points only at the owner's own item", async () => {
  const headers = { authorization: `Bearer ${await jwt()}`, origin: "https://app.example", "content-type": "application/json" };
  const enabled = { ...env, BOT_REQUESTS_UI_ENABLED: "true" };
  const request = () => new Request("https://api.example/api/v1/bot/requests", { method: "POST", headers, body: "{}" });
  const blocked = await handleBotRequests(request(), enabled, fetch, async () => { throw new BotRequestError("pending_request_exists", "/tasks/12"); });
  assert.equal(blocked.status, 409);
  assert.equal((await blocked.json()).error.details.source_href, "/tasks/12");
  const external = await handleBotRequests(request(), enabled, fetch, async () => { throw new BotRequestError("pending_request_exists", "https://evil.example/tasks/12"); });
  assert.equal((await external.json()).error.details, undefined);
});

test("task history publishes only the latest available draft path even when that request is outside the page", async () => {
  const headers = { authorization: `Bearer ${await jwt()}` };
  for (const truncated of [false, true]) {
    const client = { async query(sql) {
      if (sql.includes("FROM users")) return { rows: [{ id: "42" }] };
      if (!sql.includes("FROM bot_requests r")) return { rows: [] };
      assert.match(sql, /d\.project_id IS NOT DISTINCT FROM t\.project_id/);
      const rows = Array.from({ length: truncated ? 51 : 2 }, (_, i) => ({
        id: crypto.randomUUID(), source_kind: "task", source_id: "12", operation: "create_document_draft",
        instruction: i === 0 ? "確認\n参考資料：[途中の非公開名](/d" : "確認\n参考資料：[前稿]のみ参照可",
        state: "completed", result_id: !truncated && i === 1 ? "99" : "50", latest_draft_id: "99",
        created_at: "2026-11-14T00:00:00Z", expires_at: "2099-01-01T00:00:00Z",
      }));
      return { rows };
    }};
    const response = await handleBotRequests(new Request("https://api.example/api/v1/bot/requests?source_kind=task&source_id=12", { headers }),
      enabled, fetch, async (_env, run) => run(client));
    assert.equal(response.status, 200);
    const page = await response.json();
    assert.equal(page.latest_draft_href, "/documents/99");
    assert.equal(page.requests[0].instruction, "確認");
    assert.equal(page.requests[0].reference_needs_edit, true);
    assert.equal(page.requests[1].instruction, "確認\n参考資料：[前稿]のみ参照可");
    assert.equal(page.requests[1].reference_needs_edit, undefined);
    assert.doesNotMatch(JSON.stringify(page), /途中の非公開名/);
    assert.equal(page.truncated, truncated);
    assert.equal(page.requests.length, truncated ? 50 : 2);
    assert.equal(page.requests[0].result_href, "/documents/50");
    assert.equal(Object.hasOwn(page.requests[0], "latest_draft_id"), false);
  }
});

test("listing keeps a past-due request and expires only the signed-in user's pending rows", async () => {
  const updates = [];
  const queries = [];
  const client = {
    async query(sql, params) {
      const text = String(sql);
      queries.push(text);
      if (text.includes("FROM users")) return { rows: [{ id: "42" }] };
      if (text.includes("UPDATE bot_requests")) {
        updates.push(params);
        return { rows: [] };
      }
      if (text.includes("FROM bot_requests")) {
        return { rows: [{
          id: "11111111-1111-4111-8111-111111111111",
          source_kind: "task",
          source_id: "12",
          operation: "create_document_draft",
          state: "expired",
          target_status: null,
          created_at: "2026-11-01T00:00:00.000Z",
          expires_at: "2026-11-02T00:00:00.000Z",
          instruction: "残す",
          result_id: null,
          result_status: null,
          wake_state: null,
        }] };
      }
      return { rows: [] };
    },
  };
  const response = await handleBotRequests(
    new Request("https://api.example/api/v1/bot/requests?source_kind=task&source_id=12", { headers: { authorization: `Bearer ${await jwt()}` } }),
    { ...env, BOT_REQUESTS_UI_ENABLED: "true" },
    fetch,
    async (_env, run) => run(client),
  );
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.requests.length, 1);
  assert.equal(body.requests[0].state, "expired");
  assert.equal(body.requests[0].instruction, "残す");
  assert.equal(body.requests[0].expires_at, "2026-11-02T00:00:00.000Z");
  assert.deepEqual(updates, [["42"]]);
  assert.equal(queries.filter(sql => sql.includes("UPDATE bot_requests")).length, 1);
  assert.match(queries.find(sql => sql.includes("UPDATE bot_requests")), /user_id=\$1::bigint AND state='pending' AND expires_at<=clock_timestamp\(\)/);
  assert.equal(queries.some(sql => /\bDELETE\b/i.test(sql)), false);
});

test("assignee binding maps route conflicts and a missing route", async () => {
  for (const [code, status] of [["assignee_conflict", 409], ["assignee_unconfigured", 422], ["assignee_pending", 409]]) {
    const response = await handleBotRequests(await assigneeRequest("PUT"), enabled, fetch, async () => { throw new BotRequestError(code); });
    assert.equal(response.status, status);
    assert.equal((await response.json()).error.code, code);
  }
});

test('history exposes only creation provenance and remains compatible before Muse SQL',async()=>{
  for(const installed of [false,true]){
    const queries=[];const client={async query(sql){queries.push(sql);
      if(sql.includes('SELECT u.id::text'))return {rows:[{id:'42'}]};
      if(sql.includes('AS has_requester'))return {rows:[{has_requester:installed}]};
      if(sql.includes('FROM bot_requests r'))return {rows:[{id:crypto.randomUUID(),source_kind:'task',source_id:'12',operation:'create_document_draft',state:'pending',target_status:null,created_at:'2026-11-14T00:00:00Z',expires_at:'2099-01-01T00:00:00Z',created_by_bot:installed,connection_id:'11111111-1111-4111-8111-111111111111',requester_connection_id:'PRIVATE_ORIGIN_ID',connection_disconnected:installed,redirect_host:'PRIVATE_HOST',client_id:'PRIVATE_CLIENT'}]};
      return {rows:[]};
    }};
    const response=await handleBotRequests(new Request('https://api.example/api/v1/bot/requests',{headers:{authorization:`Bearer ${await jwt()}`}}),{...env,BOT_REQUESTS_UI_ENABLED:'true',BOT_REQUEST_MUSE_ENABLED:'false'},fetch,async(_env,run)=>run(client));
    assert.equal(response.status,200);const body=await response.json();
    assert.equal(body.requests[0].created_by_bot,installed);assert.equal(body.requests[0].connection_id,'11111111-1111-4111-8111-111111111111');assert.doesNotMatch(JSON.stringify(body),/PRIVATE_ORIGIN|requester_connection_id/);
    assert.equal(body.requests[0].connection_disconnected, installed ? true : undefined);
    assert.doesNotMatch(JSON.stringify(body), /PRIVATE_HOST|PRIVATE_CLIENT|redirect_host|client_id/);
    const history=queries.find(sql=>sql.includes('FROM bot_requests r'));
    assert.ok(history.includes(installed?'(r.requester_connection_id IS NOT NULL) AS created_by_bot':'false AS created_by_bot'));
  }
});


test("settings assignee GET requires a browser session and both UI flags", async () => {
  const url = "https://api.example/api/v1/bot/requests/assignees";
  for (const flag of [undefined, "false", "TRUE"]) {
    assert.equal((await handleBotRequests(await assigneeRequest("GET"), { ...enabled, BOT_REQUEST_ASSIGNEES_ENABLED: flag })).status, 404);
  }
  const anonymous = await handleBotRequests(new Request(url), enabled);
  assert.equal(anonymous.status, 401);
  assert.equal(anonymous.headers.get("cache-control"), "no-store");
  const headers = { authorization: `Bearer ${await jwt()}` };
  for (const query of ["?source_id=1", "?user_id=2"]) {
    assert.equal((await handleBotRequests(new Request(url + query, { headers }), enabled)).status, 400);
  }
});

test("settings assignee GET returns private choices without requiring a source", async () => {
  let called = false;
  const response = await handleBotRequests(await assigneeRequest("GET"), enabled, fetch, async () => {
    called = true;
    return { connections: [], assignees: [] };
  });
  assert.equal(called, true);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(await response.json(), { connections: [], assignees: [] });
});


test("conversation queries are opt-in and reject malformed or extra query input before DB", async()=>{
 const headers={authorization:`Bearer ${await jwt()}`};
 const id=crypto.randomUUID();let reads=0;
 const db=async()=>{reads++;throw Error("unexpected DB")};
 assert.equal((await handleBotRequests(new Request(`https://api.example/api/v1/bot/requests?conversation_id=${id}`,{headers}),enabled,fetch,db)).status,404);
 for(const suffix of [`conversation_id=${id}&user_id=1`,`conversation_id=${"-".repeat(36)}`,`conversation_id=${id}&conversation_id=${id}`]) {
  const response=await handleBotRequests(new Request(`https://api.example/api/v1/bot/requests?${suffix}`,{headers}),{...enabled,BOT_REQUEST_CONVERSATIONS_ENABLED:"true"},fetch,db);
  assert.equal(response.status,400);
 }
 assert.equal(reads,0);
});


test("conversation detail reuses the private request-list route without accepting other filters", async()=>{
 const headers={authorization:`Bearer ${await jwt()}`};
 const id=crypto.randomUUID();
 const page={conversation_id:id,requests:[],truncated:false};
 const response=await handleBotRequests(new Request(`https://api.example/api/v1/bot/requests?conversation_id=${id}`,{headers}),{...enabled,BOT_REQUEST_CONVERSATIONS_ENABLED:"true"},fetch,async()=>page);
 assert.equal(response.status,200);
 assert.equal(response.headers.get("cache-control"),"no-store");
 assert.deepEqual(await response.json(),page);
});

test("hidden task results keep the request without a link, title or excerpt in both browser views", async () => {
  const headers = {authorization:`Bearer ${await jwt()}`};
  const id = crypto.randomUUID();
  const row = {id, source_kind:"task", source_id:"12", state:"completed", operation:"create_document_draft",
    instruction:"元の依頼", created_at:new Date(0), expires_at:new Date(), result_id:null};
  for (const thread of [false,true]) {
    const url = thread ? `conversation_id=${id}` : "source_kind=task&source_id=12";
    const page = {truncated:false, requests:[thread
      ? {...row, result_id:"99", result_available:false, result_title:"移動先の題名", result_text:"移動先の本文", result_text_truncated:true}
      : row]};
    const response = await handleBotRequests(new Request(`https://api.example/api/v1/bot/requests?${url}`, {headers}),
      {...enabled,BOT_REQUEST_CONVERSATIONS_ENABLED:"true"}, fetch, async () => page);
    assert.equal(response.status, 200);
    const [result] = (await response.json()).requests;
    assert.equal(result.instruction, row.instruction);
    assert.equal(result.result_href, null);
    assert.equal(result.result_available, false);
    assert.doesNotMatch(JSON.stringify(result), /移動先|documents\/99|result_id/);
    if (thread) assert.equal(result.result_text_truncated, false);
  }
});

test("conversation detail returns the same 404 as flag-off when storage is not ready", async()=>{
 const headers={authorization:`Bearer ${await jwt()}`},queries=[];
 const request=()=>new Request(`https://api.example/api/v1/bot/requests?conversation_id=${crypto.randomUUID()}`,{headers});
 const off=await handleBotRequests(request(),enabled);
 let inTransaction=false;
 const client={async query(sql){
  queries.push(sql);
  if(sql==="BEGIN")inTransaction=true;
  if(sql==="COMMIT"||sql==="ROLLBACK")inTransaction=false;
  if(sql.includes("FROM users"))return {rows:[{id:"42"}]};
  if(sql.includes("AS references_ready")){assert.equal(inTransaction,true);return {rows:[{ready:false}]};}
  if(sql.includes("FROM bot_requests"))throw Object.assign(Error("private database detail"),{code:"42703"});
  return {rows:[]};
 }};
 const on=await handleBotRequests(request(),{...enabled,BOT_REQUEST_CONVERSATIONS_ENABLED:"true"},fetch,async(_env,run)=>run(client));
 assert.equal(on.status,404);assert.deepEqual(await on.json(),await off.json());
 assert.equal(on.headers.get("cache-control"),"no-store");
 assert.equal(queries.filter(sql=>sql.includes("FROM pg_attribute")).length,1);
 assert.equal(queries.some(sql=>sql.includes("FROM bot_requests")),false);
 assert.equal(queries.at(-1),"COMMIT");
});

test('preview deadlines follow the Muse connection rather than another notifiable connection', async t => {
 const now=Date.parse('2026-12-01T01:00:00Z');t.mock.timers.enable({apis:['Date'],now});
 const subject=crypto.randomUUID(),target=crypto.randomUUID(),other=crypto.randomUUID();
 const client={query:async sql=>{
  const text=String(sql);
  if(text.includes('FROM users'))return{rows:[{id:'42'}]};
  if(text.includes('FROM tasks s'))return{rows:[{title:'対象',version:'1:2026-12-01T00:00:00.000000Z',attachment_bytes:10,task_body_attachment_bytes:20,status:'pending'}]};
  if(text.includes('FROM bot_connections'))return{rows:[{id:other,can_draft:true},{id:target,can_draft:true}]};
  if(text.includes('AS slots(slot)'))return{rows:[{slot:'muse',connection_id:target,can_draft:true}]};
  if(text.includes('FROM pg_attribute'))return{rows:[{ready:true}]};
  assert.doesNotMatch(text,/INSERT|UPDATE|DELETE/);
  return{rows:[]};
 }};
 for(const [pilot,offset] of [[other,300000],[target,0]]){
  const response=await handleBotRequests(new Request('https://api.example/api/v1/bot/requests/preview?source_kind=task&source_id=1',{headers:{authorization:`Bearer ${await jwt(subject)}`}}),{
   ...enabled,BOT_REQUEST_MUSE_ENABLED:'true',BOT_REQUEST_CONVERSATIONS_ENABLED:'true',
   BOT_REQUESTS_WEBHOOK_ENABLED:'true',BOT_REQUESTS_PILOT_SUBJECT:subject,BOT_REQUESTS_PILOT_CONNECTION_ID:pilot,
   BOT_REQUESTS_WEBHOOK_URL:'https://muse.example/hook',BOT_REQUESTS_WEBHOOK_ORIGIN:'https://muse.example',BOT_REQUESTS_WEBHOOK_PATH:'/hook',BOT_REQUESTS_WEBHOOK_KEY:'fixture',
  },async()=>assert.fail('Preview must not notify the Bot'),async(_env,run)=>run(client));
  assert.equal(response.status,200);
  const body=await response.json();
  assert.equal(body.assignees[0].can_wake,offset===0);
  assert.deepEqual(body.request_options,{enabled:true,min_due_at:new Date(now+offset).toISOString(),recommended_due_at:new Date(now+900000).toISOString(),max_due_at:new Date(now+7*86400000).toISOString()});
 }
});

test('invalid_deadline exposes only the minimum and the same actionable JST guidance',async()=>{
 const min='2026-12-01T01:05:00.000Z';
 const response=await handleBotRequests(new Request('https://api.example/api/v1/bot/requests',{method:'POST',headers:{authorization:`Bearer ${await jwt()}`,origin:'https://app.example','content-type':'application/json'},body:'{}'}),enabled,fetch,async()=>{throw new BotRequestError('invalid_deadline',null,min)});
 assert.equal(response.status,422);
 const body=await response.json();assert.equal(body.error.code,'invalid_deadline');
 assert.deepEqual(body.error.details,{min_due_at:min});assert.match(body.error.message,/最短.*12月1日.*10:05.*日本時間.*7日/);
});

test('manual connection previews carry each connection deadline window independently of order', async t => {
 const now=Date.parse('2026-12-01T01:00:00Z');t.mock.timers.enable({apis:['Date'],now});
 const subject=crypto.randomUUID(),awake=crypto.randomUUID(),polling=crypto.randomUUID();
 for(const ids of [[awake,polling],[polling,awake]]){
  const client={query:async sql=>{
   const text=String(sql);
   if(text.includes('FROM users'))return{rows:[{id:'42'}]};
   if(text.includes('FROM tasks s'))return{rows:[{title:'対象',version:'1:2026-12-01T00:00:00.000000Z',attachment_bytes:10,status:'pending'}]};
   if(text.includes('FROM bot_connections'))return{rows:ids.map(id=>({id,can_draft:true}))};
   if(text.includes('FROM pg_attribute'))return{rows:[{ready:true}]};
   assert.doesNotMatch(text,/INSERT|UPDATE|DELETE/);return{rows:[]};
  }};
  for(const conversations of [true,false]){
   const response=await handleBotRequests(new Request('https://api.example/api/v1/bot/requests/preview?source_kind=task&source_id=1',{headers:{authorization:`Bearer ${await jwt(subject)}`}}),{
    ...enabled,BOT_REQUEST_ASSIGNEES_ENABLED:'false',BOT_REQUEST_CONVERSATIONS_ENABLED:String(conversations),
    BOT_REQUEST_TARGET_FETCH_INTERVAL_MS:'1200000',BOT_REQUEST_RECOMMENDED_DUE_OFFSET_MS:'600000',
    BOT_REQUESTS_WEBHOOK_ENABLED:'true',BOT_REQUESTS_PILOT_SUBJECT:subject,BOT_REQUESTS_PILOT_CONNECTION_ID:awake,
    BOT_REQUESTS_WEBHOOK_URL:'https://muse.example/hook',BOT_REQUESTS_WEBHOOK_ORIGIN:'https://muse.example',BOT_REQUESTS_WEBHOOK_PATH:'/hook',BOT_REQUESTS_WEBHOOK_KEY:'fixture',
   },async()=>assert.fail('Preview must not notify the Bot'),async(_env,run)=>run(client));
   assert.equal(response.status,200);const body=await response.json();
   assert.equal(body.assignees,undefined);
   for(const connection of body.connections){
    assert.equal(connection.can_wake,connection.id===awake);
    assert.deepEqual(connection.deadline_window,conversations?{
     min_due_at:new Date(now+(connection.id===awake?0:1200000)).toISOString(),
     recommended_due_at:new Date(now+(connection.id===awake?600000:1200000)).toISOString(),
     max_due_at:new Date(now+7*86400000).toISOString(),
    }:undefined);
   }
  }
 }
});

test("overnight: switched off is 422 before the database, errors map, and the preview adds the queue only when on", async () => {
  const headers = { authorization: `Bearer ${await jwt()}`, origin: "https://app.example", "content-type": "application/json" };
  const body = JSON.stringify({ client_operation_id: crypto.randomUUID(), connection_id: crypto.randomUUID(), source_kind: "task", source_id: "1",
    expected_source_version: "1:2026-12-01T00:00:00.000000Z", operation: "create_document_draft", request_mode: "overnight" });
  const post = () => new Request("https://api.example/api/v1/bot/requests", { method: "POST", headers, body });
  const noDb = async () => assert.fail("switched-off overnight must not reach the database");
  for (const flags of [{}, { BOT_REQUEST_CONVERSATIONS_ENABLED: "true" }, { BOT_REQUEST_OVERNIGHT_ENABLED: "true" },
    { BOT_REQUEST_CONVERSATIONS_ENABLED: "true", BOT_REQUEST_OVERNIGHT_ENABLED: "TRUE" }]) {
    const response = await handleBotRequests(post(), { ...enabled, ...flags }, fetch, async (_env, run) => run({ query: noDb }));
    assert.equal(response.status, 422);
    assert.equal((await response.json()).error.code, "overnight_unavailable");
  }
  const on = { ...enabled, BOT_REQUEST_CONVERSATIONS_ENABLED: "true", BOT_REQUEST_OVERNIGHT_ENABLED: "true" };
  for (const [code, status] of [["overnight_not_ready", 503], ["overnight_queue_full", 409]]) {
    const response = await handleBotRequests(post(), on, fetch, async () => { throw new BotRequestError(code); });
    assert.equal(response.status, status);
    assert.equal((await response.json()).error.code, code);
  }
  const connection = crypto.randomUUID();
  const client = { query: async sql => {
    const text = String(sql);
    if (text.includes("FROM users")) return { rows: [{ id: "42" }] };
    if (text.includes("FROM tasks s")) return { rows: [{ title: "対象", version: "1:2026-12-01T00:00:00.000000Z", attachment_bytes: 10, task_body_attachment_bytes: 20, status: "pending" }] };
    if (text.includes("FROM bot_connections")) return { rows: [{ id: connection, can_draft: true }] };
    if (text.includes("FROM pg_attribute") || text.includes("position('overnight'")) return { rows: [{ ready: true }] };
    if (text.includes("request_mode='overnight'")) return { rows: [{ connection_id: connection, pending: 3 }] };
    assert.doesNotMatch(text, /INSERT|UPDATE|DELETE/);
    return { rows: [] };
  } };
  const preview = env => handleBotRequests(new Request("https://api.example/api/v1/bot/requests/preview?source_kind=task&source_id=1", { headers: { authorization: headers.authorization } }),
    env, fetch, async (_env, run) => run(client));
  assert.deepEqual((await (await preview(on)).json()).overnight, { enabled: true, limit: 10, queues: [{ connection_id: connection, pending: 3 }] });
  assert.equal(Object.hasOwn(await (await preview({ ...on, BOT_REQUEST_OVERNIGHT_ENABLED: "false" })).json(), "overnight"), false);
});

test("inbox and review: hidden unless both flags are exactly true, SQL missing is 404, errors map", async () => {
  const { BotReviewError } = await import("../src/bot-inbox.ts");
  const auth = { authorization: `Bearer ${await jwt()}` };
  const headers = { ...auth, origin: "https://app.example", "content-type": "application/json" };
  const id = crypto.randomUUID();
  const inbox = () => new Request("https://api.example/api/v1/bot/inbox", { headers: auth });
  const review = (body = { decision: "accepted", client_operation_id: crypto.randomUUID() }) =>
    new Request(`https://api.example/api/v1/bot/requests/${id}/review`, { method: "POST", headers, body: JSON.stringify(body) });
  const noDb = async () => assert.fail("switched-off inbox must not reach the database");
  for (const flags of [{}, { BOT_INBOX_ENABLED: "true" }, { BOT_REQUEST_CONVERSATIONS_ENABLED: "true" },
    { BOT_INBOX_ENABLED: "TRUE", BOT_REQUEST_CONVERSATIONS_ENABLED: "true" }]) {
    for (const request of [inbox(), review()]) {
      const response = await handleBotRequests(request, { ...enabled, ...flags }, fetch, noDb);
      assert.equal(response.status, 404);
    }
  }
  // The routes are mounted on the worker.
  const routed = await worker.fetch(inbox(), { ...env, BOT_REQUESTS_UI_ENABLED: "true" });
  assert.equal(routed.status, 404);
  assert.equal((await routed.json()).error.code, "not_found");
  const on = { ...enabled, BOT_INBOX_ENABLED: "true", BOT_REQUEST_CONVERSATIONS_ENABLED: "true" };
  const now = new Date("2026-12-02T19:12:00Z");
  const client = (ready = true) => ({ query: async sql => {
    const text = String(sql);
    if (text.includes("FROM users")) return { rows: [{ id: "42" }] };
    if (text.includes("owner_review_operation_id'))=4")) return { rows: [{ ready, assignee: true }] };
    if (text.includes("FROM pg_attribute")) return { rows: [{ ready: true }] };
    if (text.includes("count(*)::int AS count")) return { rows: [{ count: 7 }] };
    if (text.includes("FROM bot_requests r") && text.includes("LEFT JOIN documents d")) return { rows: [{ id, source_kind: "task", source_id: "5", completed_at: now,
      source_title: "対象", result_id: "9", result_title: "下書き", assignee_slot: "reno", client_name: "x", task_status: "pending", task_version: "1:2026-12-01T00:00:00.000000Z" }] };
    assert.doesNotMatch(text, /INSERT|UPDATE|DELETE/);
    return { rows: [] };
  } });
  const listed = await handleBotRequests(inbox(), on, fetch, async (_env, run) => run(client()));
  assert.equal(listed.status, 200);
  assert.deepEqual(await listed.json(), { count: 7, limit: 20, next_cursor: null, items: [{ id, source_kind: "task", source_id: "5", source_href: "/tasks/5", source_title: "対象",
    result_href: "/documents/9", result_title: "下書き", completed_at: now.toISOString(), bot_name: "レノ", task: { status: "pending", version: "1:2026-12-01T00:00:00.000000Z" } }] });
  assert.equal((await handleBotRequests(inbox(), on, fetch, async (_env, run) => run(client(false)))).status, 404);
  assert.equal((await handleBotRequests(new Request("https://api.example/api/v1/bot/inbox?x=1", { headers: auth }), on, fetch, noDb)).status, 400);
  const cursor = "2026-12-03T00:00:00.000001Z|11111111-1111-4111-8111-111111111111";
  for (const query of ["cursor=bad", `cursor=${encodeURIComponent(cursor)}&cursor=${encodeURIComponent(cursor)}`, "cursor=2026-12-03T00:00:00Z%7C11111111-1111-4111-8111-111111111111"])
    assert.equal((await handleBotRequests(new Request(`https://api.example/api/v1/bot/inbox?${query}`, { headers: auth }), on, fetch, noDb)).status, 400);
  assert.equal((await handleBotRequests(new Request(`https://api.example/api/v1/bot/inbox?cursor=${encodeURIComponent(cursor)}`, { headers: auth }), on, fetch, async (_env, run) => run(client(true)))).status, 200);
  for (const [code, status] of [["review_not_found", 404], ["review_exists", 409], ["review_not_allowed", 409]]) {
    const response = await handleBotRequests(review(), on, fetch, async () => { throw new BotReviewError(code); });
    assert.equal(response.status, status);
    assert.equal((await response.json()).error.code, code);
  }
  // A redo without a note, or a note on OK, is invalid before any write.
  for (const body of [{ decision: "redo", client_operation_id: crypto.randomUUID() }, { decision: "accepted", note: "x", client_operation_id: crypto.randomUUID() }]) {
    const response = await handleBotRequests(review(body), on, fetch, async (_env, run) => run(client()));
    assert.equal(response.status, 400);
  }
  // Cross-site posts are refused.
  const crossSite = new Request(`https://api.example/api/v1/bot/requests/${id}/review`, { method: "POST", headers: { ...headers, origin: "https://evil.example" }, body: "{}" });
  assert.equal((await handleBotRequests(crossSite, on, fetch, noDb)).status, 400);
});

function taskRequestFixture(t, mode) {
  const subject = crypto.randomUUID(), connection = crypto.randomUUID(), id = crypto.randomUUID();
  const input = {
    source_kind: "task", source_id: "12", connection_id: connection, client_operation_id: crypto.randomUUID(),
    expected_source_version: "1:2026-12-01T00:00:00.000000Z", operation: "create_document_draft", instruction: "案を作る",
  };
  const config = {
    ...enabled, BOT_REQUESTS_WEBHOOK_ENABLED: "true", BOT_REQUESTS_PILOT_SUBJECT: subject,
    BOT_REQUESTS_PILOT_CONNECTION_ID: connection, BOT_REQUESTS_WEBHOOK_KEY: "test-only",
    BOT_REQUESTS_WEBHOOK_URL: "https://routine.example/hook", BOT_REQUESTS_WEBHOOK_ORIGIN: "https://routine.example",
    BOT_REQUESTS_WEBHOOK_PATH: "/hook",
  };
  if (mode) {
    config.BOT_REQUEST_CONVERSATIONS_ENABLED = "true";
    config.BOT_REQUEST_OVERNIGHT_ENABLED = "true";
    config.BOT_INBOX_ENABLED = "true";
    input.request_mode = mode;
    if (mode === "overnight") delete input.instruction;
  }
  const row = { id, request_mode: mode, source_kind: "task", source_id: "12", operation: input.operation, state: "pending",
    created_at: new Date(), expires_at: new Date(Date.now() + 60000) };
  const state = { commits: 0, connections: 0, jobs: [], sends: 0, stored: null, wake: null, connection };
  const db = async (_, run) => {
    state.connections++;
    let released = false;
    try {
      return await run({ async query(sql, params) {
        if (released) throw Error("database client already released");
        if (sql === "COMMIT") {
          if (state.failCommit === state.commits + 1) throw Error("commit failed");
          state.commits++;
        }
        if ((sql.includes("FROM pg_attribute") && !sql.includes("bot_request_wakeups")) || sql.includes("position('overnight'")) return { rows: [{ ready: true }] };
        if (sql.includes("AS recent")) return { rows: [{ ...row, id: params[0], state: "completed", recent: true, instruction: "元の依頼", connection_id: connection }] };
        if (sql.includes("RETURNING owner_reviewed_at")) return { rows: [{ owner_reviewed_at: new Date() }] };
        if (sql.includes("SELECT coalesce(r.conversation_id")) return { rows: [{ conversation_id: params[0], attachment: "none" }] };
        if (sql.includes("FROM users")) return { rows: [{ id: "7" }] };
        if (sql.includes("FROM bot_connections")) return { rows: [{ id: connection }] };
        if (sql.includes("client_operation_id=$2")) return { rows: state.stored ? [state.stored] : [] };
        if (sql.includes("SELECT project_id::text FROM tasks")) return { rows: [{ project_id: null }] };
        if (sql.includes("FROM tasks s")) return { rows: [{ title: "Task", version: input.expected_source_version }] };
        if (sql.includes("INSERT INTO bot_requests ")) {
          state.stored = { ...row, fingerprint: params[5], instruction: params[12] };
          return { rows: [row] };
        }
        if (sql.includes("to_regclass")) return { rows: [{ present: true, has_mode: Boolean(mode) }] };
        if (sql.includes("FROM bot_requests r JOIN")) {
          if (!mode && sql.includes("r.request_mode")) throw Error("column r.request_mode does not exist");
          const request_mode = sql.includes("r.request_mode") ? state.stored?.request_mode : null;
          return { rows: [{ connection_id: state.connection, request_mode, state: "pending", connection_open: true }] };
        }
        if (sql.includes("FROM bot_request_wakeups")) return { rows: state.wake ? [{ state: state.wake, stale: false }] : [] };
        if (sql.includes("INSERT INTO bot_request_wakeups")) {
          state.wake = "reserved";
          return { rows: [{ reserved_at: "2026-12-14 13:00:00.123456+00" }] };
        }
        if (sql.includes("UPDATE bot_request_wakeups")) state.wake = params[3];
        return { rows: [] };
      } });
    } finally { released = true; }
  };
  t.mock.method(globalThis, "fetch", async () => Response.json({ Status: 0, Answer: [{ type: 1, data: "8.8.8.8" }] }));
  const ctx = { waitUntil(job) { state.jobs.push(job); } };
  async function save(send, context = ctx, suffix = "", body = input) {
    const request = new Request("https://api.example/api/v1/bot/requests" + suffix, {
      method: "POST", headers: { authorization: `Bearer ${await jwt(subject)}`, origin: "https://app.example", "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const response = await handleBotRequests(request, config, async (_url, init) => {
      state.payload = JSON.parse(init.body);
      state.sends++;
      state.commitsAtSend = state.commits;
      return send();
    }, db, context);
    return response.json();
  }
  return { save, config, state, id, input };
}

test("a task save returns after commit and reservation while a slow wake completes separately", async t => {
  const { save, state, id } = taskRequestFixture(t);
  const delivery = Promise.withResolvers();
  const send = () => delivery.promise;
  let timeout;
  try {
    const result = await Promise.race([save(send), new Promise(resolve => { timeout = setTimeout(() => resolve(null), 2000); })]);
    assert.ok(result, "save is still waiting for webhook delivery");
    assert.equal(result.request.id, id);
    assert.equal(result.wake, "reserved");
    assert.equal(state.commits, 2);
    assert.equal(state.connections, 1);
    assert.equal(state.jobs.length, 1);
    assert.equal(state.wake, "reserved");
    const replay = await save(send);
    assert.equal(replay.replayed, true);
    assert.equal(replay.wake, "reserved");
    assert.equal(state.jobs.length, 1);
  } finally {
    clearTimeout(timeout);
    delivery.resolve(new Response(null, { status: 200 }));
    await Promise.all(state.jobs);
  }
  assert.equal(state.commitsAtSend, 2);
  assert.equal(state.sends, 1);
  assert.equal(state.wake, "accepted");
  assert.equal(state.connections, 3);
});

test("non-pilot task requests skip the notification database round trip", async t => {
  const { save, state, config } = taskRequestFixture(t);
  config.BOT_REQUESTS_PILOT_CONNECTION_ID = crypto.randomUUID();
  const result = await save();
  assert.equal(result.wake, "unconfigured");
  assert.equal(state.commits, 1);
  assert.equal(state.connections, 1);
  assert.equal(state.jobs.length, 0);
  assert.equal(state.sends, 0);
});

test("the stored connection must qualify for a task notification", async t => {
  const { save, state } = taskRequestFixture(t);
  state.connection = crypto.randomUUID();
  assert.equal((await save()).wake, "unconfigured");
  assert.equal(state.jobs.length, 0);
  assert.equal(state.sends, 0);
});

test("a rejected background wake does not undo or resend a saved task request", async t => {
  const { save, state, id } = taskRequestFixture(t);
  const result = await save(() => new Response(null, { status: 302 }));
  await Promise.all(state.jobs);
  assert.equal(result.request.id, id);
  assert.equal(state.wake, "rejected");
  assert.equal((await save()).wake, "rejected");
  assert.equal(state.sends, 1);
});

test("a failed save never schedules a wake; a failed reservation preserves the committed save", async t => {
  t.mock.method(console, "error", () => {});
  const { state, save, id } = taskRequestFixture(t);
  state.failCommit = 1;
  const failed = await save();
  assert.equal(failed.error.code, "temporarily_unavailable");
  assert.equal(state.commits, 0);
  assert.equal(state.jobs.length, 0);
  state.stored = null;
  state.failCommit = 2;
  const saved = await save();
  assert.equal(saved.request.id, id);
  assert.equal(saved.wake, "unknown");
  assert.equal(state.commits, 1);
  assert.equal(state.jobs.length, 0);
  assert.equal(state.sends, 0);
});

test("without a Worker lifetime context a task save still waits for the notification outcome", async t => {
  const { save, state } = taskRequestFixture(t);
  const saved = await save(() => new Response(null, { status: 200 }), null);
  assert.equal(saved.wake, "accepted");
  assert.equal(state.wake, "accepted");
  assert.equal(state.sends, 1);
  assert.equal(state.jobs.length, 0);
});

test("overnight pilot save, replay and explicit /wake never reserve or post, even after the flag turns off", async t => {
  const { save, state, id, config } = taskRequestFixture(t, "overnight");
  const result = await save();
  assert.equal(result.request.request_mode, "overnight");
  assert.equal(result.wake, "unconfigured");
  assert.match(wakeMessage(result.wake), /保存済み/);
  assert.doesNotMatch(wakeMessage(result.wake), /受け付け/);
  assert.equal(canRetryWake(result.wake), false);
  const replay = await save();
  assert.equal(replay.replayed, true);
  assert.equal(replay.wake, result.wake);
  config.BOT_REQUEST_OVERNIGHT_ENABLED = "false";
  config.BOT_REQUEST_CONVERSATIONS_ENABLED = "false";
  assert.equal((await save(undefined, null, `/${id}/wake`, {})).wake, "unconfigured");
  assert.deepEqual([state.jobs.length, state.sends, state.wake], [0, 0, null]);
});

test("legacy schema without request_mode still allows a pilot /wake and deduplicates retries", async t => {
  const { save, state, id, config } = taskRequestFixture(t);
  config.BOT_REQUESTS_WEBHOOK_ENABLED = "false";
  assert.equal((await save()).wake, "unconfigured");
  config.BOT_REQUESTS_WEBHOOK_ENABLED = "true";
  const retry = () => save(() => new Response(null, { status: 200 }), null, `/${id}/wake`, {});
  assert.equal((await retry()).wake, "accepted");
  assert.deepEqual(state.payload, { event: "bot_request.saved" });
  assert.equal((await retry()).wake, "skipped");
  assert.equal(state.sends, 1);
});

test("redo saves an overnight reply without a second database call or a wake", async t => {
  const { save, state } = taskRequestFixture(t, "overnight");
  const result = await save(undefined, null, `/${crypto.randomUUID()}/review`, {
    decision: "redo", note: "短く", client_operation_id: crypto.randomUUID(),
  });
  assert.equal(result.review.reply.request_mode, "overnight");
  assert.deepEqual([state.connections, state.sends, state.wake], [1, 0, null]);
});

test("immediate pilot saves still deliver exactly the saved event", async t => {
  const { save, state } = taskRequestFixture(t, "immediate");
  assert.equal((await save(() => new Response(null, { status: 200 }))).wake, "reserved");
  await Promise.all(state.jobs);
  assert.equal(state.sends, 1);
  assert.deepEqual(state.payload, { event: "bot_request.saved" });
});

for (const mode of [undefined,"overnight","redo"]) test(`reference restrictions survive ${mode ?? "regular"} saves but ambiguous input cannot be sent`, async t => {
  const { save, state, config, input } = taskRequestFixture(t, mode ? "overnight" : undefined);
  config.BOT_REQUESTS_WEBHOOK_ENABLED = "false";
  const op = crypto.randomUUID();
  const post = text => mode === "redo"
    ? save(undefined, null, `/${op}/review`, {decision:"redo", note:text, client_operation_id:crypto.randomUUID()})
    : save(undefined, null, "", {...input, [mode ? "overnight_note" : "instruction"]:text});
  const invalid = await post("参考資料：[以前の名前](/docu");
  assert.equal(invalid.error?.code, "reference_ambiguous");
  assert.doesNotMatch(JSON.stringify(invalid), /以前の名前/);
  assert.equal(state.stored, null);
  const restriction = "参考資料：[前稿]のみ参照可。他の資料は使わない";
  const valid = await post(restriction);
  assert.equal(valid.error, undefined);
  assert.ok(state.stored.instruction.includes(restriction));
  assert.equal(state.sends,0);
});

test("acceptance rechecks the saved project and locks the still-visible draft before approving", async () => {
  const { reviewBrowserBotRequest } = await import("../src/bot-inbox.ts");
  const id = crypto.randomUUID(), version = "1:2026-12-01T00:00:00.000000Z";
  let recorded = false;
  const db = { async query(sql, params) {
    if (sql.includes("FROM users")) return {rows:[{id:"42"}]};
    if (sql.includes("pg_attribute")) return {rows:[{ready:true,assignee:true}]};
    if (sql.includes("FROM bot_requests r")) return {rows:[{id,operation:"create_document_draft",state:"completed",recent:true,
      source_kind:"task",source_id:"3",project_id:"4",result_id:"5"}]};
    if (sql.includes("FROM projects")) return {rows:[{id:"4"}]};
    if (sql.includes("FROM tasks t")) {
      assert.match(sql,/t\.project_id IS NOT DISTINCT FROM \$3::bigint/);
      assert.match(sql,/d\.project_id IS NOT DISTINCT FROM t\.project_id/);
      assert.match(sql,/d\.closed_at IS NULL AND NOT d\.protection_enabled/);
      assert.match(sql,/FOR UPDATE OF t FOR SHARE OF d/);
      assert.deepEqual(params,["3","42","4","5"]);
      return {rows:[]};
    }
    if (sql.includes("UPDATE bot_requests SET owner_review")) {
      recorded = true;
      return {rows:[{owner_reviewed_at:new Date()}]};
    }
    assert.doesNotMatch(sql,/UPDATE tasks|INSERT INTO (task_status_events|product_events)/);
    return {rows:[]};
  }};
  const result = await reviewBrowserBotRequest(db,{kind:"browser",subject:crypto.randomUUID()},id,
    {decision:"accepted",client_operation_id:crypto.randomUUID(),expected_task_version:version},{overnight:false,canNotify:()=>false});
  assert.equal(result.task_update,"skipped");
  assert.ok(recorded);
});

test("a reconnected task receives one wake only after explicit pilot rebinding", async t => {
  const { save, config, input, id, state } = taskRequestFixture(t, "deadline");
  input.due_at = new Date(Date.now() + 60 * 60 * 1000).toISOString();
  const ready = { ...config };
  for (const key of Object.keys(config)) if (key.startsWith("BOT_REQUESTS_") && key !== "BOT_REQUESTS_UI_ENABLED") delete config[key];
  assert.equal((await save()).wake, "unconfigured");
  assert.ok(state.stored);
  const retry = () => save(() => new Response(null, { status: 200 }), null, `/${id}/wake`, {});
  Object.assign(config, ready, { BOT_REQUESTS_PILOT_CONNECTION_ID: crypto.randomUUID() });
  assert.equal((await retry()).wake, "unconfigured");
  config.BOT_REQUESTS_PILOT_CONNECTION_ID = state.connection;
  config.BOT_REQUESTS_PILOT_SUBJECT = crypto.randomUUID();
  assert.equal((await retry()).wake, "unconfigured");
  assert.equal(state.sends, 0);
  config.BOT_REQUESTS_PILOT_SUBJECT = ready.BOT_REQUESTS_PILOT_SUBJECT;
  assert.equal((await retry()).wake, "accepted");
  assert.equal((await retry()).wake, "skipped");
  assert.deepEqual(state.payload, { event: "bot_request.saved" });
  assert.equal(state.sends, 1);
});

test("redo notifies the authorized connection once without sending the revision note", async t => {
  const { save, state } = taskRequestFixture(t, "immediate");
  const result = await save(() => new Response(null, { status: 200 }), null, `/${crypto.randomUUID()}/review`, {
    decision: "redo", note: "申込締切を先頭に", client_operation_id: crypto.randomUUID(),
  });
  assert.ok(result.review?.reply, JSON.stringify(result.error));
  assert.equal(state.wake, "accepted");
  assert.equal(state.sends, 1);
  assert.deepEqual(state.payload, { event: "bot_request.saved" });
});
