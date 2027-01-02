import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { Pool } from "pg";
import { DatabaseUnavailableError } from "../src/db.ts";
import { handleBotMcp } from "../src/bot-mcp.ts";
import { AuthenticationError } from "../src/auth.ts";
import { useBotConnection, withBotConnection } from "../src/bot-connections.ts";
const subject = "2f1cc6e1-8f0b-4db9-929f-511e157fe821";
const connectionId = "4f1cc6e1-8f0b-4db9-929f-511e157fe821";
const identity = () => ({
  subject,
  connectionId,
  clientId: "fixture",
  providerGrantId: "grant",
  issuer: "https://issuer.example",
  resource: "https://worker.example/mcp",
  scopes: ["tasks:read"],
  consentVersion: 1,
  expiresAt: Math.floor(Date.now() / 1000) + 600,
});
function fixture(scopes = ["tasks:read"]) {
  const calls = [];
  let checks = 0;
  let verifies = 0;
  const env = {
    MCP_ENABLED: "true", MCP_READ_ENABLED: "true",
    MCP_CURSOR_SECRET: crypto.randomUUID() + crypto.randomUUID(),
    MCP_PUBLIC_ORIGIN: "https://worker.example",
    BOT_OAUTH_ISSUER: "https://issuer.example",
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
    BOT_AUTH: {
      async verifyAccessToken() {
        verifies++;
        return { ...identity(), scopes };
      },
    },
  };
  const client = {
    async query(sql, values) {
      if (sql.includes("AS lineage")) return { rows: [{lineage:false}] };
      calls.push({ sql, values });
      return { rows: [] };
    },
  };
  const run = async (_env, token, required, callback) => {
    checks++;
    assert.deepEqual(required, token.scopes);
    return callback(
      { kind: "bot", userId: "42", subject, connectionId, scopes },
      client,
    );
  };
  return {
    env,
    calls,
    client,
    run,
    get checks() {
      return checks;
    },
    get verifies() {
      return verifies;
    },
  };
}
function rpc(method, args = {}, version = "2026-07-28", headers = {}) {
  const modern = version === "2026-07-28";
  const params = modern
    ? {
        ...args,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": version,
          "io.modelcontextprotocol/clientInfo": {
            name: "read-fixture",
            version: "1",
          },
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      }
    : args;
  return new Request("https://worker.example/mcp", {
    method: "POST",
    headers: {
      authorization: "Bearer opaque-fixture",
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": version,
      "Mcp-Method": method,
      ...(method === "tools/call" ? { "Mcp-Name": args.name } : {}),
      ...headers,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
}
async function message(response) {
  const text = await response.text();
  return response.headers.get("content-type")?.includes("text/event-stream")
    ? JSON.parse(
        text
          .split("\n")
          .find((s) => s.startsWith("data:"))
          .slice(5),
      )
    : JSON.parse(text);
}

async function observed(run) {
  const events = [];
  const original = console.info;
  console.info = (value) => events.push(JSON.parse(value));
  try { await run(events); } finally { console.info = original; }
}

test("MCP diagnostics are off by default, including non-exact opt-in values", async () => {
  await observed(async events => {
    for (const enabled of [undefined, "false", "TRUE", "1"]) {
      const f = fixture();
      f.env.MCP_DIAGNOSTICS_ENABLED = enabled;
      const request = new Request("https://worker.example/mcp");
      const response = await handleBotMcp(request, f.env, f.run);
      assert.equal(response.status, 401);
      assert.equal(response.headers.get("x-request-id"), null);
    }
    assert.deepEqual(events, []);
  });
});

test("MCP diagnostics correlate denied and paused responses without recording request data", async () => {
  await observed(async events => {
    const f = fixture();
    f.env.MCP_DIAGNOSTICS_ENABLED = "true";
    f.env.MCP_ENABLED = "false";
    const marker = "private-query-body-token-account-marker";
    for (const authorized of [false, true]) {
      const request = new Request(`https://worker.example/mcp?secret=${marker}`, {
        method: "POST",
        headers: { "x-request-id": marker, ...(authorized ? { authorization: `Bearer ${marker}` } : {}) },
        body: JSON.stringify({ marker }),
      });
      const response = await handleBotMcp(request, f.env, f.run);
      assert.equal(response.status, authorized ? 503 : 401);
      assert.equal(response.headers.get("cache-control"), "no-store");
      const event = events.at(-1);
      assert.deepEqual(events.at(-2), {
        event: "bot.mcp", action: "request_received",
        request_id: response.headers.get("x-request-id"),
        mcp_enabled: false, read_enabled: false,
      });
      assert.match(response.headers.get("x-request-id"), /^[0-9a-f-]{36}$/);
      assert.deepEqual(event, {
        event: "bot.mcp", action: "request_completed",
        request_id: response.headers.get("x-request-id"),
        http_status: response.status, mcp_enabled: false, read_enabled: false,
        connection_check: "not_observed",
      });
    }
    assert.equal(events.length, 4);
    assert.equal(f.checks, 0);
    assert.doesNotMatch(JSON.stringify(events), new RegExp(marker));
    assert.notEqual(events[0].request_id, events[2].request_id);
  });
});

test("MCP rechecks the SQL connection on the same valid credential after revocation and records the boundary", async () => {
  await observed(async events => {
    const f = fixture();
    f.env.MCP_DIAGNOSTICS_ENABLED = "true";
    const credential = identity();
    f.env.BOT_AUTH.verifyAccessToken = async () => credential;
    let revoked = false;
    let connectionChecks = 0;
    let taskReads = 0;
    const client = {
      async query(sql) {
        if (sql.includes("FROM bot_connections c")) {
          assert.match(sql, /FROM users u/);
          assert.equal(events.at(-1).action, "request_received");
          connectionChecks++;
          assert.match(sql, /revoked_at IS NULL/);
          return { rows: revoked ? [] : [{ user_id: "42", scopes: ["tasks:read"] }] };
        }
        if (sql.includes("FROM tasks t")) taskReads++;
        return { rows: [] };
      },
    };
    const run = (_env, token, required, callback) => useBotConnection(client, token, required, callback);
    for (const expected of [200, 401]) {
      const response = await handleBotMcp(rpc("tools/call", { name: "list_tasks", arguments: {} }), f.env, run);
      assert.equal(response.status, expected);
      const event = events.at(-1);
      assert.equal(event.http_status, expected);
      assert.equal(event.request_id, response.headers.get("x-request-id"));
      assert.equal(event.connection_check, revoked ? "not_observed" : "passed");
      assert.equal(event.mcp_enabled, true);
      assert.equal(event.read_enabled, true);
      if (revoked) assert.equal((await message(response)).error.code, "unauthorized");
      revoked = true;
    }
    assert.ok(credential.expiresAt > Date.now() / 1000);
    assert.equal(connectionChecks, 2);
    assert.equal(taskReads, 1);
    assert.equal(events.length, 4);
    assert.doesNotMatch(JSON.stringify(events), /opaque-fixture|grant|subject|fixture|tools\/call|list_tasks/);
  });
});

test("MCP diagnostic delivery failure does not change allowed or rejected responses", async () => {
  const f = fixture();
  f.env.MCP_DIAGNOSTICS_ENABLED = "true";
  const original = console.info;
  let attempts = 0;
  console.info = () => { attempts++; throw new Error("private-log-delivery-error"); };
  try {
    const denied = await handleBotMcp(new Request("https://worker.example/mcp"), f.env, f.run);
    assert.equal(denied.status, 401);
    assert.equal((await message(denied)).error.code, "unauthorized");
    const allowed = await handleBotMcp(rpc("tools/call", { name: "list_tasks", arguments: {} }), f.env, f.run);
    assert.equal(allowed.status, 200);
    assert.deepEqual(JSON.parse((await message(allowed)).result.content[0].text).items, []);
    assert.equal(attempts, 4);
  } finally { console.info = original; }
});
test("MCP read discovery checks SQL grant each time and advertises only allowed tools", async () => {
  const f = fixture();
  for (const method of ["server/discover", "tools/list"]) {
    const response = await handleBotMcp(rpc(method), f.env, f.run);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    const body = await message(response);
    assert.doesNotMatch(JSON.stringify(body), /get_resume_cards/);
    if (method === "tools/list") {
      assert.deepEqual(
        body.result.tools.map((tool) => tool.name),
        ["list_tasks"],
      );
      assert.equal(
        body.result.tools[0].inputSchema.additionalProperties,
        false,
      );
      assert.equal(body.result.tools[0].annotations.readOnlyHint, true);
    } else assert.ok(body.result.capabilities.tools);
  }
  assert.equal(f.checks, 2);
  assert.equal(f.calls.length, 0);
});
test("MCP read tools use DTOs and reject missing scopes and extra arguments before data SQL", async () => {
  const f = fixture(["tasks:read", "resume:read"]);
  const response = await handleBotMcp(
    rpc("tools/call", { name: "list_tasks", arguments: {} }),
    f.env,
    f.run,
  );
  assert.equal(response.status, 200);
  assert.deepEqual(
    JSON.parse((await message(response)).result.content[0].text),
    { items: [], next_cursor: null, truncated: false },
  );
  assert.equal(f.calls.length, 1);
  for (const [name, args] of [
    ["get_resume_cards", { visited: [] }],
    ["list_tasks", { user_id: "9" }],
    ["list_tasks", { limit: 51 }],
    ["list_tasks", { cursor: "broken" }],
  ]) {
    const before = f.calls.length;
    const result = await message(
      await handleBotMcp(
        rpc("tools/call", { name, arguments: args }),
        f.env,
        f.run,
      ),
    );
    assert.ok(result.error || result.result?.isError);
    assert.equal(f.calls.length, before);
  }
  const readonly = fixture(["resume:read"]);
  const denied = await message(
    await handleBotMcp(
      rpc("tools/call", { name: "list_tasks", arguments: {} }),
      readonly.env,
      readonly.run,
    ),
  );
  assert.ok(denied.error || denied.result?.isError);
  assert.equal(readonly.calls.length, 0);
});
test("MCP legacy stateless initializes; SDK rejects protocol/header mismatches", async () => {
  const f = fixture();
  const init = await handleBotMcp(
    rpc(
      "initialize",
      {
        protocolVersion: "2025-11-25",
        capabilities: {},
        clientInfo: { name: "legacy", version: "1" },
      },
      "2025-11-25",
    ),
    f.env,
    f.run,
  );
  assert.equal(init.status, 200);
  assert.equal((await message(init)).result.protocolVersion, "2025-11-25");
  for (const request of [
    rpc("tools/list", {}, "1900-01-01"),
    rpc("tools/list", {}, "2026-07-28", { "Mcp-Method": "tools/call" }),
  ]) {
    const result = await message(await handleBotMcp(request, f.env, f.run));
    assert.ok(result.error);
  }
  assert.equal(f.calls.length, 0);
});
test("MCP rejects oversized streams, declared bodies, batch and forbidden subscriptions before SQL", async () => {
  const f = fixture();
  let cancelled = false;
  const body = new ReadableStream({
    start(c) {
      c.enqueue(new Uint8Array(128 * 1024 + 1));
    },
    cancel() {
      cancelled = true;
    },
  });
  const stream = new Request("https://worker.example/mcp", {
    method: "POST",
    headers: {
      authorization: "Bearer opaque-fixture",
      "content-type": "application/json",
    },
    body,
    duplex: "half",
  });
  assert.equal((await handleBotMcp(stream, f.env, f.run)).status, 413);
  assert.equal(cancelled, true);
  assert.equal(
    (
      await handleBotMcp(
        rpc("tools/list", {}, "2026-07-28", {
          "content-length": String(128 * 1024 + 1),
        }),
        f.env,
        f.run,
      )
    ).status,
    413,
  );
  const batch = new Request("https://worker.example/mcp", {
    method: "POST",
    headers: {
      authorization: "Bearer opaque-fixture",
      "content-type": "application/json",
    },
    body: "[]",
  });
  assert.equal((await handleBotMcp(batch, f.env, f.run)).status, 400);
  assert.equal(
    (await handleBotMcp(rpc("subscriptions/listen"), f.env, f.run)).status,
    403,
  );
  assert.equal(f.checks, 0);
});
test("MCP rates fail closed, throttle before grants and provider, and preserve Origin boundaries", async () => {
  const f = fixture();
  const missing = { ...f.env, MCP_RATE_READ: undefined };
  assert.equal(
    (await handleBotMcp(rpc("tools/list"), missing, f.run)).status,
    503,
  );
  const ip = {
    ...f.env,
    MCP_RATE_IP: {
      async limit() {
        return { success: false };
      },
    },
  };
  assert.equal((await handleBotMcp(rpc("tools/list"), ip, f.run)).status, 429);
  assert.equal(f.verifies, 0);
  const limited = {
    ...f.env,
    MCP_RATE_READ: {
      async limit() {
        return { success: false };
      },
    },
  };
  const throttled = await handleBotMcp(rpc("tools/list"), limited, f.run);
  assert.equal(throttled.status, 429);
  assert.equal(throttled.headers.get("retry-after"), "60");
  const failed = {
    ...f.env,
    MCP_RATE_READ: {
      async limit() {
        throw new Error("private-provider-body");
      },
    },
  };
  const unavailable = await handleBotMcp(rpc("tools/list"), failed, f.run);
  assert.equal(unavailable.status, 503);
  assert.doesNotMatch(await unavailable.text(), /private-provider-body/);
  assert.equal(
    (
      await handleBotMcp(
        rpc("tools/list", {}, "2026-07-28", {
          origin: "https://attacker.example",
        }),
        f.env,
        f.run,
      )
    ).status,
    403,
  );
  assert.equal(f.checks, 0);
});

test("MCP caps result bytes and masks backend failures, and the off switch avoids verifier calls", async () => {
  const f = fixture();
  f.client.query = async () => ({
    rows: [
      {
        id: "1",
        title: "x".repeat(100000),
        status: "pending",
        project_id: null,
        scheduled_at: null,
        version: "v",
      },
    ],
  });
  assert.equal(
    (
      await handleBotMcp(
        rpc("tools/call", { name: "list_tasks", arguments: {} }),
        f.env,
        f.run,
      )
    ).status,
    413,
  );
  f.client.query = async () => {
    throw new Error("PRIVATE_DATABASE_BODY");
  };
  const failure = await message(
    await handleBotMcp(
      rpc("tools/call", { name: "list_tasks", arguments: {} }),
      f.env,
      f.run,
    ),
  );
  assert.equal(failure.result.isError, true);
  assert.doesNotMatch(JSON.stringify(failure), /PRIVATE_DATABASE_BODY/);
  const before = f.verifies;
  const disabled = await handleBotMcp(
    rpc("tools/list"),
    { ...f.env, MCP_ENABLED: "false" },
    f.run,
  );
  assert.equal(disabled.status, 503);
  assert.equal(f.verifies, before);
});

test('MCP write discovery requires both release gates, dedicated limiter and exact scope',async()=>{
  const f=fixture(['tasks:read','documents:draft:create','tasks:status:update']);
  for(const extra of [{},{MCP_WRITE_ENABLED:'true'},{MCP_WRITE_ENABLED:'true',MCP_AUDIT_POLICY_APPROVED:'true'}]){
    Object.assign(f.env,extra);
    const body=await message(await handleBotMcp(rpc('tools/list'),f.env,f.run));
    assert.deepEqual(body.result.tools.map(t=>t.name),['list_tasks']);
    assert.equal((await handleBotMcp(rpc('tools/call',{name:'create_document_draft',arguments:{request_id:crypto.randomUUID(),title:'x',body:'y'}}),f.env,f.run)).status,503);
  }
  f.env.MCP_RATE_WRITE={async limit(){return{success:true};}};
  const tools=(await message(await handleBotMcp(rpc('tools/list'),f.env,f.run))).result?.tools ?? [];
  assert.deepEqual(tools.map(t=>t.name),['list_tasks','create_document_draft','set_task_status']);
  for(const tool of tools.slice(1)){assert.equal(tool.annotations.readOnlyHint,false);assert.equal(tool.annotations.idempotentHint,true);assert.equal(tool.inputSchema.additionalProperties,false);}
  const read=fixture(['tasks:read']);Object.assign(read.env,{MCP_WRITE_ENABLED:'true',MCP_AUDIT_POLICY_APPROVED:'true',MCP_RATE_WRITE:f.env.MCP_RATE_WRITE});
  const denied=await message(await handleBotMcp(rpc('tools/call',{name:'create_document_draft',arguments:{request_id:crypto.randomUUID(),title:'x',body:'y'}}),read.env,read.run));
  assert.ok(denied.error||denied.result?.isError);assert.equal(read.calls.length,0);
});

test('MCP dedicated write rate limit rejects before grant SQL; invalid fields never start a write',async()=>{
  const f=fixture(['documents:draft:create']);Object.assign(f.env,{MCP_WRITE_ENABLED:'true',MCP_AUDIT_POLICY_APPROVED:'true',MCP_RATE_WRITE:{async limit(){return{success:false};}}});
  assert.equal((await handleBotMcp(rpc('tools/call',{name:'create_document_draft',arguments:{}}),f.env,f.run)).status,429);assert.equal(f.checks,0);
  f.env.MCP_RATE_WRITE={async limit(){return{success:true};}};
  const result=await message(await handleBotMcp(rpc('tools/call',{name:'create_document_draft',arguments:{request_id:crypto.randomUUID(),title:'x',body:'y',publication_status:'published'}}),f.env,f.run));
  assert.ok(result.error||result.result?.isError);assert.equal(f.calls.length,0);
});


test('MCP malformed write IDs fail validation without echoing submitted values',async()=>{
  const f=fixture(['documents:draft:create','tasks:status:update']);Object.assign(f.env,{MCP_WRITE_ENABLED:'true',MCP_AUDIT_POLICY_APPROVED:'true',MCP_RATE_WRITE:{async limit(){return{success:true};}}});
  for(const [name,args] of [['set_task_status',{task_id:'PRIVATE_INVALID_ID',expected_version:'1:2026-10-19T00:00:00.000000Z',status:'pending'}],['create_document_draft',{project_id:'PRIVATE_INVALID_PROJECT',title:'x',body:'y'}]]){
    const result=await message(await handleBotMcp(rpc('tools/call',{name,arguments:{request_id:crypto.randomUUID(),...args}}),f.env,f.run));
    assert.ok(result.error||result.result?.isError);assert.doesNotMatch(JSON.stringify(result),/PRIVATE_INVALID/);assert.equal(f.calls.length,0);
  }
});

test("bot request tools stay hidden unless the dedicated flag and scope are both present", async () => {
  const scopes = ["tasks:read", "documents:draft:create", "bot_requests:read"];
  const hidden = fixture(scopes);
  Object.assign(hidden.env, { MCP_WRITE_ENABLED: "true", MCP_AUDIT_POLICY_APPROVED: "true", MCP_RATE_WRITE: { async limit() { return { success: true }; } } });
  const names = async (env, run) => (await message(await handleBotMcp(rpc("tools/list"), env, run))).result.tools.map((tool) => tool.name);
  assert.deepEqual(await names(hidden.env, hidden.run), ["list_tasks", "create_document_draft"]);
  hidden.env.MCP_BOT_REQUESTS_ENABLED = "false";
  assert.deepEqual(await names(hidden.env, hidden.run), ["list_tasks", "create_document_draft"]);
  const enabled = fixture(scopes);
  Object.assign(enabled.env, hidden.env, { MCP_BOT_REQUESTS_ENABLED: "true" });
  assert.deepEqual(await names(enabled.env, enabled.run), ["list_tasks", "list_bot_requests", "create_document_draft"]);
  const requestTool=(await message(await handleBotMcp(rpc("tools/list"),enabled.env,enabled.run))).result.tools.find(tool=>tool.name==="list_bot_requests");
  assert.match(requestTool.description, /受信.*view=completed.*result_id.*result_status/);
  assert.match(requestTool.description, /移動.*閉鎖.*保護/);
  assert.match(requestTool.description, /result_statusは依頼完了時点の値/);
  assert.match(requestTool.description,/Task本文は目的・判断\/問題\/成果・作成時の説明だけ/);
  assert.match(requestTool.description,/関連資料は含まない/);
  assert.match(requestTool.description,/MCPから作る依頼は添付しない/);
  assert.doesNotMatch(requestTool.description,/get_document|reply_to_result_id/);
  assert.match(requestTool.description,/不足分は利用者へ確認/);
  const unscoped = fixture(["tasks:read", "documents:draft:create"]);
  Object.assign(unscoped.env, enabled.env);
  assert.deepEqual(await names(unscoped.env, unscoped.run), ["list_tasks", "create_document_draft"]);
  const listed = await message(await handleBotMcp(rpc("tools/call", { name: "list_bot_requests", arguments: { view: "pending", limit: 20, user_id: "9" } }), enabled.env, enabled.run));
  assert.ok(listed.result?.isError || listed.error);
  assert.equal(enabled.calls.some((call) => /update|insert/i.test(call.sql)), false);
});

test('MCP global/read/write switches are independent and global-off avoids verifier and SQL',async()=>{
  const f=fixture(['tasks:read','resume:read','documents:draft:create','tasks:status:update']);
  Object.assign(f.env,{MCP_ENABLED:'true',MCP_WRITE_ENABLED:'true',MCP_AUDIT_POLICY_APPROVED:'true',MCP_RATE_WRITE:{async limit(){return{success:true};}}});
  const names=async()=> (await message(await handleBotMcp(rpc('tools/list'),f.env,f.run))).result.tools.map(t=>t.name);
  assert.deepEqual(await names(),['list_tasks','get_resume_cards','create_document_draft','set_task_status']);
  f.env.MCP_READ_ENABLED='false';assert.deepEqual(await names(),['create_document_draft','set_task_status']);
  for(const name of ['list_tasks','get_resume_cards']) {
    const response=await handleBotMcp(rpc('tools/call',{name,arguments:{}}),f.env,f.run);
    assert.equal(response.status,200);
    const blocked=await response.json();
    assert.deepEqual(blocked.error,{code:-32602,message:`Tool ${name} not found`});
    assert.equal(blocked.result,undefined);
    assert.equal(f.calls.length,0);
  }
  f.env.MCP_READ_ENABLED='true';f.env.MCP_WRITE_ENABLED='false';assert.deepEqual(await names(),['list_tasks','get_resume_cards']);
  for(const value of [undefined,'false','TRUE']){f.env.MCP_ENABLED=value;const before=f.verifies;assert.equal((await handleBotMcp(rpc('tools/list'),f.env,f.run)).status,503);assert.equal(f.verifies,before);}
});

test('MCP 401 challenges use canonical metadata; missing, invalid, expired and revoked credentials preserve bodies', async () => {
  const metadata = 'resource_metadata="https://worker.example/.well-known/oauth-protected-resource/mcp"';
  for (const kind of ['missing', 'invalid', 'expired', 'revoked']) {
    const f = fixture();
    if (kind === 'invalid') f.env.BOT_AUTH.verifyAccessToken = async () => null;
    if (kind === 'expired') f.env.BOT_AUTH.verifyAccessToken = async () => ({...identity(), expiresAt: 1});
    const req = rpc('tools/list');
    req.headers.set('host', 'untrusted.example');
    if (kind === 'missing') req.headers.delete('authorization');
    const run = kind === 'revoked' ? async () => { throw new AuthenticationError('Unauthorized'); } : f.run;
    const response = await handleBotMcp(req, f.env, run);
    assert.equal(response.status, 401);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(response.headers.get('www-authenticate'), kind === 'missing' ? `Bearer ${metadata}` : `Bearer error="invalid_token", ${metadata}`);
    assert.deepEqual(await response.json(), {error: {code: 'unauthorized', message: 'Unauthorized'}});
  }
});
test('MCP forbidden Origin and operation do not claim insufficient_scope or disclose scopes', async () => {
  const f = fixture();
  for (const req of [rpc('tools/list', {}, '2026-07-28', {origin: 'https://attacker.example'}), rpc('subscriptions/listen')]) {
    const response = await handleBotMcp(req, f.env, f.run);
    assert.equal(response.status, 403);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(response.headers.get('www-authenticate'), null);
    assert.equal((await response.json()).error.code, 'forbidden');
  }
});


test('MCP 401 challenge distinguishes unsupported schemes, malformed Bearer and invalid tokens without changing status or body', async () => {
  const metadata = 'resource_metadata="https://worker.example/.well-known/oauth-protected-resource/mcp"';
  for (const [auth, error] of [['Basic synthetic', null], ['Digest synthetic', null], ['Bearer', 'invalid_request'], ['Bearer first second', 'invalid_request'], ['Bearer a.b.c', 'invalid_token'], ['Bearer opaque-invalid', 'invalid_token']]) {
    const f = fixture();
    f.env.BOT_AUTH.verifyAccessToken = async () => null;
    const req = rpc('tools/list');
    req.headers.set('authorization', auth);
    const result = await handleBotMcp(req, f.env, f.run);
    assert.equal(result.status, 401);
    assert.equal(result.headers.get('cache-control'), 'no-store');
    assert.equal(result.headers.get('www-authenticate'), `Bearer ${error ? `error="${error}", ` : ''}${metadata}`);
    assert.deepEqual(await result.json(), {error: {code: 'unauthorized', message: 'Unauthorized'}});
    assert.equal(f.checks, 0);
  }
});

test('Document tools require the dedicated flag and freshly granted documents:read scope', async()=>{
  for(const flag of [undefined,'false','TRUE','1']){
    const f=fixture(['documents:read']);f.env.MCP_DOCUMENT_READ_ENABLED=flag;
    const tools=(await message(await handleBotMcp(rpc('tools/list'),f.env,f.run))).result?.tools ?? [];
    assert.deepEqual(tools,[]);
    const denied=await message(await handleBotMcp(rpc('tools/call',{name:'get_document',arguments:{id:'8'}}),f.env,f.run));
    assert.ok(denied.error||denied.result?.isError);assert.equal(f.calls.length,0);
  }
  for(const scopes of [['documents:read'],['documents:draft:create'],['tasks:read']]){
    const f=fixture(scopes);f.env.MCP_DOCUMENT_READ_ENABLED='true';
    const names=((await message(await handleBotMcp(rpc('tools/list'),f.env,f.run))).result?.tools ?? []).map(t=>t.name);
    assert.equal(names.includes('get_document'),scopes.includes('documents:read'));
    assert.equal(names.includes('list_documents'),scopes.includes('documents:read'));
    f.env.MCP_READ_ENABLED='false';
    assert.equal(((await message(await handleBotMcp(rpc('tools/list'),f.env,f.run))).result?.tools ?? []).some(t=>['get_document','list_documents'].includes(t.name)),false);
  }
});

test('Document get carries a full 64KiB UTF-8 body through JSON escaping without lifting other result bounds',async()=>{
  const f=fixture(['documents:read']);f.env.MCP_DOCUMENT_READ_ENABLED='true';
  for(const body of ['x'.repeat(65536),'😀'.repeat(16384),'\x01'.repeat(65536)]){
    f.client.query=async()=>({rows:[{id:'8',title:'draft',status:'draft',body,body_bytes:new TextEncoder().encode(body).length}]});
    const response=await handleBotMcp(rpc('tools/call',{name:'get_document',arguments:{id:'8'}}),f.env,f.run);
    assert.equal(response.status,200);const result=await message(response);
    assert.equal(JSON.parse(result.result.content[0].text).body,body);
  }
  f.client.query=async()=>({rows:[{id:'8',body:null,body_bytes:65537}]});
  const tooLarge=await message(await handleBotMcp(rpc('tools/call',{name:'get_document',arguments:{id:'8'}}),f.env,f.run));
  assert.equal(tooLarge.result.isError,true);assert.equal(tooLarge.result.content[0].text,'document_too_large');
  assert.match(tooLarge.result.content[1].text, /64KiB.*利用者/);
  f.client.query=async()=>({rows:[]});
  const unavailable=await message(await handleBotMcp(rpc('tools/call',{name:'get_document',arguments:{id:'9'}}),f.env,f.run));
  assert.equal(unavailable.result.content[0].text,'target_unavailable');
});

function enableRequestCreation(env) {
  Object.assign(env,{MCP_WRITE_ENABLED:'true',MCP_AUDIT_POLICY_APPROVED:'true',MCP_RATE_WRITE:{async limit(){return {success:true};}},MCP_BOT_REQUESTS_ENABLED:'true',BOT_REQUEST_ASSIGNEES_ENABLED:'true',BOT_REQUEST_MUSE_ENABLED:'true',MCP_BOT_REQUEST_CREATE_ENABLED:'true'});
}
test('MCP request creation needs new scope, all write/read gates and write rate budget',async()=>{
  const args={client_operation_id:crypto.randomUUID(),assignee_slot:'muse',source_kind:'task',source_id:'8',expected_source_version:'1:2026-11-14T00:00:00.000000Z',operation:'create_document_draft',instruction:'fixture'};
  for(const key of ['MCP_WRITE_ENABLED','MCP_READ_ENABLED','MCP_AUDIT_POLICY_APPROVED','MCP_BOT_REQUESTS_ENABLED','BOT_REQUEST_ASSIGNEES_ENABLED','BOT_REQUEST_MUSE_ENABLED','MCP_BOT_REQUEST_CREATE_ENABLED']){
    const f=fixture(['bot_requests:create','tasks:read']);enableRequestCreation(f.env);f.env[key]='false';
    const names=((await message(await handleBotMcp(rpc('tools/list'),f.env,f.run))).result?.tools??[]).map(t=>t.name);
    assert.ok(!names.includes('create_bot_request'),key);
    assert.equal((await handleBotMcp(rpc('tools/call',{name:'create_bot_request',arguments:args}),f.env,f.run)).status,503);
    assert.equal(f.calls.length,0);
  }
  const unscoped=fixture(['bot_requests:read','tasks:read']);enableRequestCreation(unscoped.env);
  const denied=await message(await handleBotMcp(rpc('tools/call',{name:'create_bot_request',arguments:args}),unscoped.env,unscoped.run));
  assert.ok(denied.error||denied.result?.isError);assert.equal(unscoped.calls.length,0);
  const limited=fixture(['bot_requests:create','tasks:read']);enableRequestCreation(limited.env);limited.env.MCP_RATE_WRITE={async limit(){return {success:false};}};
  assert.equal((await handleBotMcp(rpc('tools/call',{name:'create_bot_request',arguments:args}),limited.env,limited.run)).status,429);assert.equal(limited.calls.length,0);
  const document=fixture(['bot_requests:create','documents:read']);enableRequestCreation(document.env);
  const stopped=await message(await handleBotMcp(rpc('tools/call',{name:'create_bot_request',arguments:{...args,source_kind:'document',include_source_text:false}}),document.env,document.run));
  assert.equal(stopped.result.isError,true);assert.equal(document.calls.length,0);
});

test('MCP sent history cannot be requested with only the received-read scope',async()=>{
  const f=fixture(['bot_requests:read']);enableRequestCreation(f.env);
  const blocked=await message(await handleBotMcp(rpc('tools/call',{name:'list_bot_requests',arguments:{direction:'sent',view:'completed'}}),f.env,f.run));
  assert.equal(blocked.result.isError,true);assert.equal(f.calls.length,0);
  const sender=fixture(['bot_requests:create']);enableRequestCreation(sender.env);
  const received=await message(await handleBotMcp(rpc('tools/call',{name:'list_bot_requests',arguments:{view:'pending'}}),sender.env,sender.run));
  assert.equal(received.result.isError,true);assert.equal(sender.calls.length,0);
  const completed=await message(await handleBotMcp(rpc('tools/call',{name:'list_bot_requests',arguments:{direction:'sent',view:'completed'}}),sender.env,sender.run));
  assert.deepEqual(JSON.parse(completed.result.content[0].text),{items:[],next_cursor:null});
  assert.match(sender.calls[0].sql,/requester_connection_id=\$2/);assert.ok(sender.calls[0].values.includes(connectionId));
  assert.match(sender.calls[0].sql,/NULL::text AS source_snapshot/);
});

test('MCP selects exclusive only for a consented create call, never list/read/initialize',async()=>{
  const f=fixture(['bot_requests:create','tasks:read']);enableRequestCreation(f.env);
  const options=[];const run=(env,token,required,callback,option)=>{options.push(option);return f.run(env,token,required,callback);};
  const args={client_operation_id:crypto.randomUUID(),assignee_slot:'muse',source_kind:'task',source_id:'8',expected_source_version:'1:2026-11-14T00:00:00.000000Z',operation:'create_document_draft',instruction:'fixture'};
  for(const request of [rpc('tools/list'),rpc('tools/call',{name:'list_tasks',arguments:{}}),rpc('initialize',{protocolVersion:'2025-11-25',capabilities:{},clientInfo:{name:'fixture',version:'1'}})]){
    await handleBotMcp(request,f.env,run);assert.equal(options.at(-1).exclusive,false);
  }
  await handleBotMcp(rpc('tools/call',{name:'create_bot_request',arguments:args}),f.env,run);assert.equal(options.at(-1).exclusive,true);
  const unscoped=fixture(['tasks:read']);enableRequestCreation(unscoped.env);
  const readRun=(env,token,required,callback,option)=>{assert.equal(option.exclusive,false);return unscoped.run(env,token,required,callback);};
  await handleBotMcp(rpc('tools/call',{name:'create_bot_request',arguments:args}),unscoped.env,readRun);
});

test('get_style_note only appears with dedicated flag, document read plane and fresh scope; input cannot override references', async()=>{
 for(const flags of [undefined,'false','TRUE','true']){
  const f=fixture(['documents:read']);f.env.MCP_DOCUMENT_READ_ENABLED='true';f.env.MCP_STYLE_NOTE_ENABLED=flags;
  const tools=(await message(await handleBotMcp(rpc('tools/list'),f.env,f.run))).result.tools;
  const style=tools.find(t=>t.name==='get_style_note');assert.equal(Boolean(style),flags==='true');
  if(style){assert.equal(style.annotations.readOnlyHint,true);assert.deepEqual(style.inputSchema.properties,{});assert.equal(style.inputSchema.additionalProperties,false);}
 }
 for(const scopes of [['tasks:read'],['documents:draft:create'],['documents:read']]){
  const f=fixture(scopes);f.env.MCP_STYLE_NOTE_ENABLED='true';f.env.MCP_DOCUMENT_READ_ENABLED='true';
  if(scopes.includes('documents:read'))f.env.MCP_READ_ENABLED='false';
  const tools=(await message(await handleBotMcp(rpc('tools/list'),f.env,f.run))).result?.tools??[];assert.ok(!tools.some(t=>t.name==='get_style_note'));
 }
 const f=fixture(['documents:read']);f.env.MCP_STYLE_NOTE_ENABLED='true';f.env.MCP_DOCUMENT_READ_ENABLED='true';
 const empty=await message(await handleBotMcp(rpc('tools/call',{name:'get_style_note',arguments:{}}),f.env,f.run));
 assert.deepEqual(JSON.parse(empty.result.content[0].text),{style_note:null,metrics:null,recent_feedback:[]});
 const before=f.calls.length;
 const bad=await message(await handleBotMcp(rpc('tools/call',{name:'get_style_note',arguments:{style_document_id:'8'}}),f.env,f.run));
 assert.ok(bad.result?.isError||bad.error);assert.equal(f.calls.length,before);
});

test('get_style_note uses the bounded Document wire budget for escaped body and twenty feedback entries', async()=>{
 const f=fixture(['documents:read']);f.env.MCP_STYLE_NOTE_ENABLED='true';f.env.MCP_DOCUMENT_READ_ENABLED='true';
 f.client.query=async sql=>{
  if(sql.includes('AS ready'))return{rows:[{ready:true}]};
  if(sql.includes('FROM bot_style_settings'))return{rows:[{style_document_id:'8',metrics_sheet_id:null}]};
  if(sql.includes('FROM documents d'))return{rows:[{id:'8',title:'style',version:'1:stamp',body:'\n'.repeat(16384),body_bytes:16384}]};
  if(sql.includes('read_bot_style_feedback'))return{rows:Array.from({length:20},()=>({decision:'redo',note:'a\n'.repeat(249)+'aa',created_at:new Date(0),result_title:'あ'.repeat(200)}))};
  return{rows:[]};
 };
 const response=await handleBotMcp(rpc('tools/call',{name:'get_style_note',arguments:{}}),f.env,f.run);
 assert.equal(response.status,200);const text=await response.text();assert.ok(Buffer.byteLength(text)>64*1024);assert.ok(Buffer.byteLength(text)<=1024*1024);
 const result=JSON.parse(text).result;assert.ok(!result.isError);assert.equal(JSON.parse(result.content[0].text).recent_feedback.length,20);
});

test("linked draft and status tools explain write_request_id in tools/list and on mismatch without its value", async () => {
  const f = fixture(["tasks:read", "bot_requests:read", "documents:draft:create", "tasks:status:update"]);
  Object.assign(f.env, { MCP_WRITE_ENABLED: "true", MCP_AUDIT_POLICY_APPROVED: "true", MCP_BOT_REQUESTS_ENABLED: "true",
    MCP_RATE_WRITE: { limit: async () => ({ success: true }) } });
  const tools = (await message(await handleBotMcp(rpc("tools/list"), f.env, f.run))).result.tools;
  for (const [name, fields] of [
    ["create_document_draft", { title: "テスト", body: "本文" }],
    ["set_task_status", { task_id: "42", status: "pending", expected_version: "1:2026-11-07T00:00:00.000001Z" }],
  ]) {
    const tool = tools.find(entry => entry.name === name);
    for (const description of [tool.description, tool.inputSchema.properties.request_id.description])
      assert.match(description, /bot_request_id.*request_id.*write_request_id/);
    const expected = crypto.randomUUID();
    const args = { ...fields, request_id: crypto.randomUUID(), bot_request_id: crypto.randomUUID() };
    f.client.query = async sql => {
      if (sql.includes("FROM bot_requests WHERE")) return { rows: [{ operation: name, write_request_id: expected, state: "pending" }] };
      if (sql.includes("FROM bot_write_receipts")) return { rows: [{ tool: name, fingerprint: "different" }] };
      return { rows: [] };
    };
    const call = async () => (await message(await handleBotMcp(rpc("tools/call", { name, arguments: args }), f.env, f.run))).result;
    const mismatch = await call();
    assert.equal(mismatch.isError, true);
    assert.equal(mismatch.content[0].text, "request_id_conflict");
    assert.match(mismatch.content[1].text, /bot_request_id.*request_id.*write_request_id/);
    assert.ok(!JSON.stringify(mismatch).includes(expected));
    delete args.bot_request_id;
    const conflict = await call();
    assert.equal(conflict.isError, true);
    assert.deepEqual(conflict.content[0], { type: "text", text: "request_id_conflict" });
    assert.match(conflict.content[1].text, /別.*UUID.*request_id/);
    assert.doesNotMatch(conflict.content[1].text, /write_request_id/);
  }
});

function workflowFixture(scopes) {
  const f = fixture(scopes);
  enableRequestCreation(f.env);
  Object.assign(f.env, { MCP_DOCUMENT_READ_ENABLED: "true", MCP_DOCUMENT_APPEND_ENABLED: "true",
    MCP_STYLE_NOTE_ENABLED: "true", BOT_REQUEST_CONVERSATIONS_ENABLED: "true" });
  return f;
}
async function discover(f) {
  const { result } = await message(await handleBotMcp(rpc("initialize", {
    protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "sample", version: "1" },
  }, "2025-11-25"), f.env, f.run));
  const { tools } = (await message(await handleBotMcp(rpc("tools/list"), f.env, f.run))).result;
  return { instructions: result.instructions, tools };
}

test("a linked project mismatch keeps the request pair instead of suggesting an unlinked draft", async () => {
  const f = workflowFixture(["bot_requests:read", "documents:draft:create"]);
  const { instructions, tools } = await discover(f);
  const draft = tools.find(tool => tool.name === "create_document_draft");
  const request_id = crypto.randomUUID(), bot_request_id = crypto.randomUUID();
  for (const [project, supplied] of [["12345", {}], [null, {project_id: "12345"}]]) {
    f.client.query = async sql => ({ rows: sql.includes("FROM bot_requests WHERE")
      ? [{ operation: draft.name, write_request_id: request_id, project_id: project, state: "pending" }] : [] });
    const args = { request_id, bot_request_id, title: "テスト", body: "本文", ...supplied };
    const { result } = await message(await handleBotMcp(rpc("tools/call", {name: draft.name, arguments: args}), f.env, f.run));
    assert.equal(result.isError, true);
    assert.equal(result.content[0].text, "request_id_conflict");
    const hint = result.content[1].text;
    assert.doesNotMatch(hint, /別のUUID|12345/);
    assert.ok(!hint.includes(request_id) && !hint.includes(bot_request_id));
    for (const text of [instructions, draft.description, draft.inputSchema.properties.project_id.description, hint]) {
      assert.match(text, /project_id.*null.*省略/);
      assert.match(text, /bot_request_id.*request_id.*維持/);
    }
  }
});

test("draft guidance checks reference limits before style and verifies unchanged requirements on redo", async () => {
  const f = workflowFixture(["documents:read", "bot_requests:read", "documents:draft:create"]);
  const { instructions, tools } = await discover(f);
  const describe = name => tools.find(tool => tool.name === name).description;
  assert.match(instructions, /list_bot_requests[\s\S]*参照範囲[\s\S]*get_style_note/);
  for (const text of [instructions, describe("get_style_note"), describe("list_bot_requests")]) {
    assert.match(text, /前稿だけ.*他の資料.*不要.*get_style_note.*呼ばない/);
    assert.doesNotMatch(text, /最初に読む本人|最初にget_style_note/);
  }
  for (const text of [instructions, describe("create_document_draft")]) {
    assert.match(text, /保存前.*必須条件.*日時.*手順.*文字数/);
    assert.match(text, /初稿.*同じ事実.*一度.*明示.*繰り返し/);
    assert.match(text, /やり直し.*明示.*変更.*元依頼.*維持/);
    assert.match(text, /短縮.*前稿.*文字数.*短く/);
    assert.match(text, /元依頼.*操作.*順番.*前稿.*復元/);
    assert.match(text, /短縮.*工程.*省略しない/);
    assert.match(text, /前提操作.*最終操作.*両方/);
    assert.match(text, /短縮.*敬語.*重複/);
    assert.match(text, /文字数指定.*本文.*実測.*範囲外.*再計測/);
    assert.match(text, /両立できない.*保存せず.*確認/);
  }
  assert.match(describe("list_bot_requests"), /元依頼.*維持/);
  assert.equal(f.calls.length, 0);
});

test("draft guidance states each unknown once and gathers unconfirmed points in both delivery locations", async () => {
  const f = workflowFixture(["documents:read", "bot_requests:read", "documents:draft:create"]);
  const { instructions, tools } = await discover(f);
  const draft = tools.find(tool => tool.name === "create_document_draft");
  // Evidence can be missing on a first draft or on a redo, so both are covered.
  const clauses = [
    /初稿でも修正稿でも.*同じ不明点・確認できない事項.*言い換えや別の見出し.*下書き全体で一度だけ/,
    /資料が不足.*依頼された事項のうち確認できないもの.*一つの文または一つの確認事項にまとめる/,
    /根拠がないこと自体.*本文やまとめの各所で繰り返さず/,
    /依頼されていない不明点を追加しない/,
    /依頼者が明示した繰り返しや指定の形式・必須手順は残す/,
    /保存前に下書き全体を読み直し、重複があればまとめる/,
  ];
  for (const text of [instructions, draft.description]) {
    for (const clause of clauses) assert.match(text, clause);
    // Shortening removes duplicated wording; it never asks to restate an unknown.
    assert.doesNotMatch(text, /不明点.*(繰り返す|再度|それぞれ述べ)/);
    assert.match(text, /短縮.*敬語.*重複.*短く/);
  }
  assert.equal(instructions.split("同じ不明点・確認できない事項").length - 1, 1);
  assert.equal(f.calls.length, 0);
});

test("task, resume and context reads respect reference limits without document access", async () => {
  for (const scope of ["tasks:read", "resume:read", "context:read"]) {
    const f = workflowFixture(["bot_requests:read", scope]);
    if (scope === "context:read") f.env.MCP_CONTEXT_PACK_ENABLED = "true";
    const { instructions, tools } = await discover(f);
    assert.equal(tools.some(tool => tool.name === "get_context_pack"), scope === "context:read");
    const requests = tools.find(tool => tool.name === "list_bot_requests");
    for (const text of [instructions, requests.description]) {
      assert.match(text, /範囲外の資料は一覧も本文も取得しない/);
      assert.doesNotMatch(text, /get_document|get_style_note|スタイルノート/);
    }
  }
});

test("request guidance does not advertise unavailable reads or draft writes", async () => {
  for (const grant of [["bot_requests:read"], ["documents:draft:create"], ["bot_requests:read", "documents:read"]]) {
    const f = workflowFixture(grant);
    f.env.MCP_STYLE_NOTE_ENABLED = "false";
    const { instructions, tools } = await discover(f);
    const text = [instructions, ...tools.map(t => t.description)].join("\n");
    assert.doesNotMatch(text, /get_style_note|スタイルノート/);
    if (!grant.includes("documents:read")) assert.doesNotMatch(text, /get_document/);
    if (!grant.includes("documents:draft:create")) assert.doesNotMatch(text, /保存前に.*必須条件/);
    if (!grant.includes("bot_requests:read")) assert.doesNotMatch(text, /reply_to_result_id|やり直し/);
  }
});

test("initialize describes available steps only, including the previous draft and explicit references", async () => {
  const scopes = ["tasks:read", "documents:read", "documents:append", "bot_requests:read", "documents:draft:create", "tasks:status:update"];
  const { instructions, tools } = await discover(workflowFixture(scopes));
  for (const part of ["get_style_note","style_note","metrics","recent_feedback","list_bot_requests","reply_to_result_id",
    "get_document","参考資料：[...](/documents/<id>)","truncated","body_omitted","source_snapshot_truncated",
    "create_document_draft","set_task_status","write_request_id","bot_request_id","append_document_section","Botの学び（提案）","自動上書きせず"])
    assert.ok(instructions.includes(part), part);
  assert.match(instructions, /形式や文体は利用者の指定を優先.*指定がなければ依頼の目的・読者・内容に合わせて選んで/);
  assert.match(tools.find(t => t.name === "list_bot_requests").description, /reply_to_result_id.*get_document/);

  for (const [grant, disabled, hidden] of [
    [["tasks:read"], {}, /get_style_note|metrics|reply_to_result_id|source_snapshot|body_omitted|bot_request_id|学び/],
    [["bot_requests:create"], {}, /reply_to_result_id|source_snapshot|write_request_id|未処理/],
    [["bot_requests:read"], {}, /get_document|参考資料|body_omitted|write_request_id/],
    [scopes, { BOT_REQUEST_CONVERSATIONS_ENABLED: "false" }, /reply_to_result_id/],
    [scopes, { MCP_DOCUMENT_READ_ENABLED: "false" }, /get_style_note|metrics|get_document|body_omitted|参考資料/],
    [scopes, { MCP_STYLE_NOTE_ENABLED: "false" }, /style_note|recent_feedback|metrics|スタイルノート/],
    [scopes, { MCP_WRITE_ENABLED: "false" }, /bot_request_id|body_omitted|学び|write_request_id/],
    [scopes, { MCP_BOT_REQUESTS_ENABLED: "false" }, /reply_to_result_id|source_snapshot|bot_request_id|write_request_id/],
    [scopes, { MCP_DOCUMENT_APPEND_ENABLED: "false" }, /body_omitted|学び/],
  ]) {
    const f = workflowFixture(grant);
    Object.assign(f.env, disabled);
    const current = await discover(f);
    assert.doesNotMatch(current.instructions, hidden);
    assert.equal(current.instructions.includes("下書きの形式や文体"), current.tools.some(t => t.name === "create_document_draft"));
    for (const tool of tools) {
      if (!current.tools.some(item => item.name === tool.name)) assert.ok(!current.instructions.includes(tool.name), tool.name);
    }
    assert.equal(f.calls.length, 0);
  }
});

test("write and append failures preserve the code, with safe operation-specific recovery", async () => {
  const f = workflowFixture(["documents:draft:create","documents:read","documents:append","tasks:read","tasks:status:update","bot_requests:read"]);
  const version = "1:2026-10-19T00:00:00.000000Z";
  const draft = { title: "sample", body: "sample" };
  const section = { document_id: "8", heading: "sample", body: "sample", expected_version: version };
  const rows = { document_id: "8", rows: [{ unknown: "sample" }], expected_revision: 1 };
  const status = { task_id: "8", status: "pending", expected_version: version };
  const check = async (name, fields, code, pattern) => {
    const request_id = crypto.randomUUID();
    f.client.query = async sql => {
      if (sql.includes("FROM bot_requests WHERE")) return { rows: [{
        write_request_id: request_id, operation: name, state: "pending", actionable: false,
      }] };
      if (sql.includes("FROM tasks")) return { rows: [{ status: "pending", version: "changed" }] };
      if (sql.includes("d.content_format,d.publication_status")) return { rows: [{
        content_format: name === "append_sheet_rows" ? "sheet" : "page", publication_status: "draft",
      }] };
      if (sql.includes("AS body_bytes")) return { rows: [{ version: code === "version_conflict" ? "changed" : version, body_bytes: 65535 }] };
      if (sql.includes("to_regclass")) return { rows: [{ ready: true }] };
      if (sql.includes("FOR UPDATE OF d")) return { rows: [{ id: "8" }] };
      if (sql.includes("SELECT data,revision")) return { rows: [{
        revision: code === "version_conflict" ? 2 : 1, data: { columns: [{ id: "title", name: "Title", type: "text" }], rows: [] },
      }] };
      return { rows: [] };
    };
    const call = rpc("tools/call", { name, arguments: { request_id, ...fields } });
    const { result } = await message(await handleBotMcp(call, f.env, f.run));
    assert.equal(result.isError, true);
    assert.deepEqual(result.content[0], { type: "text", text: code });
    assert.match(result.content[1].text, pattern);
    assert.doesNotMatch(JSON.stringify(result.content), /sample|bot_write_receipts|document_sheets/);
    assert.ok(!JSON.stringify(result).includes(request_id));
  };
  await check("create_document_draft", { ...draft, body: "あ".repeat(22000) }, "document_too_large", /64KiB/);
  await check("create_document_draft", { ...draft, bot_request_id: crypto.randomUUID() }, "request_expired", /list_bot_requests.*pending/);
  await check("set_task_status", status, "version_conflict", /list_tasks.*version.*同じrequest_id/);
  await check("append_document_section", section, "version_conflict", /get_document.*version.*同じrequest_id/);
  await check("append_document_section", section, "document_too_large", /16KiB.*64KiB/);
  await check("append_document_section", { ...section, body: "あ".repeat(5500) }, "document_too_large", /16KiB.*64KiB/);
  await check("append_sheet_rows", rows, "version_conflict", /get_document.*revision.*同じrequest_id/);
  await check("append_sheet_rows", rows, "invalid_rows", /get_document.*sheet.columns.*列ID.*型.*選択肢/);
});

test("context packs require new consent and request grants before any data SQL", async () => {
  const invoke = async (f, args) => message(await handleBotMcp(rpc("tools/call",
    { name: "get_context_pack", arguments: args }), f.env, f.run));
  const direct = { scope: { task_id: "7" } };
  for (const [scopes, flag] of [[["documents:read", "tasks:read", "bot_requests:read"], "true"], [["tasks:read", "context:read"], "false"]]) {
    const f = workflowFixture(scopes);
    f.env.MCP_CONTEXT_PACK_ENABLED = flag;
    const { instructions, tools } = await discover(f);
    assert.ok(!tools.some(t => t.name === "get_context_pack"));
    assert.doesNotMatch(instructions, /get_context_pack/);
    const denied = await invoke(f, direct);
    assert.ok(denied.error || denied.result?.isError);
    assert.equal(f.calls.length, 0);
  }
  const f = workflowFixture(["context:read"]);
  f.env.MCP_CONTEXT_PACK_ENABLED = "true";
  const { tools } = await discover(f);
  assert.equal(tools.find(t => t.name === "get_context_pack")?.annotations.readOnlyHint, true);
  assert.match(tools.find(t => t.name === "get_context_pack").description, /retry_after_seconds/);
  assert.match((await discover(f)).instructions, /retry_after_seconds.*同じ.*index_pending.*最大5回.*index_propagating.*最大5回.*合計10回/);
  for (const args of [{ bot_request_id: crypto.randomUUID() }, { ...direct, document_ids: ["42"] }, {}, { scope: { project_id: "5" } }]) {
    const denied = await invoke(f, args);
    assert.ok(denied.error || denied.result?.isError);
    assert.equal(f.calls.length, 0);
  }
  const received = workflowFixture(["context:read", "bot_requests:read"]);
  received.env.MCP_CONTEXT_PACK_ENABLED = "true";
  assert.match((await discover(received)).instructions, /list_bot_requests[\s\S]*参照範囲[\s\S]*get_context_pack[\s\S]*bot_request_id/);
  const missing = await invoke(received, { bot_request_id: crypto.randomUUID() });
  assert.equal(missing.result.isError, true);
  assert.equal(received.calls.length, 1);
  assert.ok(received.calls[0].values.includes(connectionId));
  assert.ok(received.calls[0].values.includes(subject));
  f.client.query = async sql => ({ rows: sql.includes("AS match_rank") ? [
    { kind: "task", id: "7", title: "記事", body: "記事の目的", updated_at: "2026-12-01T01:00:00Z", task_id: "7" },
  ] : [{ title: "記事", task_id: "7" }] });
  const result = await invoke(f, direct);
  assert.equal(JSON.parse(result.result.content[0].text).items[0].excerpt, "記事の目的");
});

test("context timing: opt-in measures one pack through commit without inputs or identifiers", async t => {
  let clock=0;
  t.mock.method(performance,"now",()=>clock);
  const f=workflowFixture(["context:read"]);
  f.env.MCP_CONTEXT_PACK_ENABLED="true";
  const token={...identity(),scopes:["context:read"]};
  f.env.BOT_AUTH.verifyAccessToken=async()=>{clock+=37;return token};
  const run=async (_env,token,required,callback,options)=>{
    assert.equal(options.pipeline,true);
    const db={query:async sql=>{
      if(sql.includes("FROM bot_connections c")&&sql.includes("FOR SHARE OF c")){
        clock+=9;
        return {rows:[{user_id:"42",scopes:required}]};
      }
      if(sql.includes("AS match_rank")){
        clock+=28;
        return {rows:[{kind:"task",id:"7",task_id:"7",body:"private-body",title:"private-title"}]};
      }
      if(sql.includes("AS installed")){clock+=13;return {rows:[{task_id:"7",title:"private-title"}]} }
      if(sql==="COMMIT")clock+=19;
      return {rows:[]};
    }};
    return useBotConnection(db,token,required,callback,options);
  };
  const invoke=()=>handleBotMcp(rpc("tools/call",{name:"get_context_pack",
    arguments:{scope:{task_id:"7"},query:"private-input"}}),f.env,run);
  await observed(async events=>{
    for(const flag of [undefined,"false","true"]){
      f.env.MCP_DIAGNOSTICS_ENABLED=flag;
      const res=await invoke();
      assert.equal(res.status,200);
      assert.match((await message(res)).result.content[0].text,/private-body/);
    }
    const timings=events.filter(e=>e.event==="context_pack_timing");
    assert.equal(timings.length,1);
    const [m]=timings;
    assert.equal(m.outcome,"ok");
    assert.equal(m.auth_ms,37);
    assert.equal(m.grant_ms,9);
    assert.equal(m.anchor_ms,13);
    assert.equal(m.rank_ms,28);
    assert.equal(m.commit_ms,19);
    assert.equal(m.total_ms,106);
    for(const [key,value] of Object.entries(m)){
      if(!["event","outcome"].includes(key))assert.ok(key.endsWith("_ms")&&Number.isSafeInteger(value)&&value>=0,key);
    }
    assert.doesNotMatch(JSON.stringify(m),/private|subject|request_id|fixture|connection_id|select /i);
    await discover(f);
    assert.equal(events.filter(e=>e.event==="context_pack_timing").length,1);
  });
  t.mock.method(console,"info",()=>{throw Error("log unavailable")});
  assert.match((await message(await invoke())).result.content[0].text,/private-body/);
});

test("context timing: an unavailable grant produces no successful pack or private log fields", async ()=>{
  const f=workflowFixture(["context:read"]);
  Object.assign(f.env,{MCP_CONTEXT_PACK_ENABLED:"true",MCP_DIAGNOSTICS_ENABLED:"true"});
  await observed(async events=>{
    const res=await handleBotMcp(rpc("tools/call",{name:"get_context_pack",arguments:{scope:{task_id:"7"}}}),
      f.env,async()=>{throw Error("private database details")});
    assert.equal(res.status,503);
    assert.deepEqual(events.filter(e=>e.event==="context_pack_timing").map(e=>e.outcome),["failed"]);
    assert.doesNotMatch(JSON.stringify(events),/private database/);
  });
});

test("MCP pipeline sends setup in order, drains errors, and never enters the callback on failure", async ()=>{
  for(const fail of [0,1,2,-1]){
    const sent=[],settled=[];
    let entered=false;
    const client={pipeline:true,query:async sql=>{
      const i=sent.length;
      sent.push(sql);
      await new Promise(resolve=>setImmediate(resolve));
      settled.push(i);
      if(i===fail)throw Error("setup "+i);
      return {rows:[{user_id:"42",scopes:["context:read"]}]};
    }};
    const result=useBotConnection(client,{...identity(),scopes:["context:read"]},["context:read"],async()=>{
      assert.deepEqual(settled,[0,1,2]);
      entered=true;
    },{pipeline:true}).then(()=>null,e=>e);
    const batch=sent.slice();
    const error=await result;
    assert.equal(batch.length,3);
    assert.match(batch[0],/^BEGIN/);
    assert.match(batch[1],/pg_advisory_xact_lock_shared/);
    assert.match(batch[2],/FOR SHARE OF c/);
    assert.equal(entered,fail===-1);
    assert.equal(sent[3],fail===-1?"COMMIT":"ROLLBACK");
    assert.equal(error?.message,fail>=0?"setup "+fail:undefined);
  }
});

test("MCP pipeline handles a socket closed by a query timeout without an uncaught error", async t=>{
  // Exercise pg's real timeout and Pool lifecycle. Acknowledge startup
  // with ReadyForQuery, then leave every pipelined command unanswered.
  class SilentSocket extends EventEmitter {
    writable=true;
    connect(){setImmediate(()=>this.emit("connect"))}
    setNoDelay(){}
    setKeepAlive(){}
    write(){
      if(!this.started){
        this.started=true;
        setImmediate(()=>this.emit("data",Buffer.from([90,0,0,0,5,73])));
      }
      return true;
    }
    destroy(){
      if(this.closed)return;
      this.closed=true;
      process.nextTick(()=>this.emit("close"));
    }
    end(){this.destroy()}
  }
  const socket=new SilentSocket();
  const connect=Pool.prototype.connect;
  t.mock.method(Pool.prototype,"connect",function(...args){
    Object.assign(this.options,{stream:socket,query_timeout:35,ssl:false});
    return connect.apply(this,args);
  });
  let entered=false;
  await assert.rejects(withBotConnection({HYPERDRIVE_WRITER:{connectionString:"postgres://localhost/noop"}},
    {...identity(),scopes:["context:read"]},["context:read"],async()=>{entered=true},{pipeline:true}), DatabaseUnavailableError);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(socket.started,true);
  assert.equal(socket.closed,true);
  assert.equal(entered,false);
});

test("context timing: a failed search is not counted as response serialization", async t=>{
  const f=workflowFixture(["context:read"]);
  Object.assign(f.env,{MCP_CONTEXT_PACK_ENABLED:"true",MCP_DIAGNOSTICS_ENABLED:"true"});
  let clock=0;
  t.mock.method(performance,"now",()=>clock);
  f.client.query=async()=>{clock+=410;throw Error("private failure")};
  await observed(async events=>{
    const msg=await message(await handleBotMcp(rpc("tools/call",{
      name:"get_context_pack",arguments:{scope:{task_id:"7"}}}),f.env,f.run));
    assert.equal(msg.result.isError,true);
    const [record]=events.filter(e=>e.event==="context_pack_timing");
    assert.equal(record.outcome,"failed");
    assert.equal(record.anchor_ms,410);
    assert.equal(record.serialize_ms,0);
  });
});
