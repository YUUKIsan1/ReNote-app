import { authenticator } from "./helpers/bot-passkey-authenticator.mjs";
import assert from "node:assert/strict";
import { before, after, test } from "node:test";
import { createHash, randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { SignJWT } from "jose";
import {productionBotProfile,smokeBotProfile} from './helpers/bot-profile.mjs';
import {
  makeAuthzDb,
  authzDbUrl,
  authzInitOnce,
  seedUser,
  seedTask,
} from "./helpers/authz-db.mjs";
const READY = Boolean(authzDbUrl());
const require = createRequire(import.meta.url),
  wrangler = require.resolve("wrangler/package.json");
const { Miniflare, convertV4MiniflareOptions } =
  createRequire(wrangler)("miniflare");
const oauthObservations = [];
const runtimeMessages = [];
function captureOAuthObservation({ message }) {
  runtimeMessages.push(message);
  if (message.startsWith('{"event":"bot.oauth",')) {
    oauthObservations.push(JSON.parse(message));
  }
}
async function observedSince(offset, predicate) {
  for (let attempt = 0; attempt < 50; attempt++) {
    const entries = oauthObservations.slice(offset);
    if (predicate(entries)) return entries;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.fail("Expected OAuth observation not delivered by runtime");
}
const origin = "https://bot-api.example",
  frontend = "https://app.example",
  redirect = "https://client.example/callback";
const secret = randomBytes(32).toString("hex");
const writerPassword = randomBytes(32).toString("hex");
let mf, db, owner, other, dir, clientId, runtimeOptions;
let metadataFetches = 0;
let clock;
const ownerKey = authenticator("app.example");
const jwt = (subject, claims = {}) =>
  new SignJWT({
    role: "authenticated",
    session_id: crypto.randomUUID(),
    ...claims,
  })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(subject)
    .setIssuer("https://fixture.supabase.co/auth/v1")
    .setAudience("authenticated")
    .setExpirationTime(Math.floor((clock ?? Date.now()) / 1000) + 300)
    .sign(new TextEncoder().encode(secret));
const request = (path, init = {}) =>
  mf.dispatchFetch(origin + path, { ...init, redirect: "manual" });
const management = async (
  path,
  body,
  subject = owner,
  clientHeaders = {},
  claims = {},
) =>
  bufferedRequest("/api/v1/bot/" + path, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      ...clientHeaders,
      authorization: `Bearer ${await jwt(subject, claims)}`,
      origin: frontend,
      "content-type": "application/json",
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
async function bufferedRequest(path, init) {
  const result = await request(path, init);
  // Drain runtime-backed streams before explicit DO eviction; keep assertions on a detached response.
  return new Response(await result.arrayBuffer(), {
    status: result.status,
    headers: result.headers,
  });
}
async function restartRuntime() {
  await mf.dispose();
  mf = new Miniflare(runtimeOptions);
  await mf.ready;
}
async function setReuseFlag(flag) {
  await mf.setOptions({...runtimeOptions,workers:runtimeOptions.workers.map(worker=>{
    const env={...worker.config.env};
    if(flag===undefined)delete env.BOT_REFRESH_REUSE_REVOKE_ENABLED;
    else env.BOT_REFRESH_REUSE_REVOKE_ENABLED={type:'text',value:flag};
    return {...worker,config:{...worker.config,env}};
  })});
}
before(async () => {
  if (!READY) return;
  db = await makeAuthzDb();
  const sql = readFileSync(
    new URL("../sql/create-bot-connections-production.sql", import.meta.url),
    "utf8",
  );
  const lifecycle = readFileSync(
    new URL("../sql/product-events-lifecycle-production.sql", import.meta.url),
    "utf8",
  );
  await authzInitOnce(
    db.client,
    "public._bot_oauth_runtime_fixture",
    `DO $$ BEGIN IF to_regrole('renote_prod_workers_writer') IS NULL THEN CREATE ROLE renote_prod_workers_writer LOGIN NOSUPERUSER NOBYPASSRLS; END IF; END $$; ALTER ROLE renote_prod_workers_writer LOGIN PASSWORD '${writerPassword}'; GRANT USAGE ON SCHEMA public TO renote_prod_workers_writer; GRANT SELECT ON users,withdrawn_users,withdrawal_storage_cleanups,projects,tasks,memos,documents TO renote_prod_workers_writer;\n${lifecycle}\n${sql}`,
  );
  await db.client.query(
    readFileSync(
      new URL("../sql/create-bot-passkeys.sql", import.meta.url),
      "utf8",
    ),
  );
  for (const name of ["create-bot-writes-production.sql","audit-lifecycle-production.sql","bot-refresh-reuse-production.sql"]) {
    await db.client.query(readFileSync(new URL(`../sql/${name}`,import.meta.url),"utf8"));
  }
  const own = await seedUser(db.client, "bo_owner"),
    outsider = await seedUser(db.client, "bo_other");
  owner = (
    await db.client.query("SELECT supabase_id::text FROM users WHERE id=$1", [
      own,
    ])
  ).rows[0].supabase_id;
  other = (
    await db.client.query("SELECT supabase_id::text FROM users WHERE id=$1", [
      outsider,
    ])
  ).rows[0].supabase_id;
  await db.client.query(
    "INSERT INTO bot_passkey_accounts(user_id,supabase_subject,rp_id) VALUES($1,$2,'app.example')",
    [own, owner],
  );
  await db.client.query(
    "INSERT INTO bot_passkey_credentials(id,user_id,supabase_subject,rp_id,credential_id,public_key,counter) VALUES($1,$2,$3,'app.example',$4,$5,0)",
    [
      ownerKey.record.id,
      own,
      owner,
      ownerKey.record.credentialId,
      ownerKey.record.publicKey,
    ],
  );
  await seedTask(db.client, own);
  await seedTask(db.client, outsider);
  dir = mkdtempSync(join(tmpdir(), "renote-bot-oauth-"));
  execFileSync(
    process.execPath,
    [
      join(dirname(wrangler), "bin/wrangler.js"),
      "deploy",
      "test/fixtures/bot-oauth-clock.ts",
      "--config",
      "wrangler.bot-oauth.example.jsonc",
      "--dry-run",
      "--outdir",
      join(dir, "bundle"),
    ],
    {
      cwd: new URL("..", import.meta.url),
      env: {
        ...process.env,
        XDG_CONFIG_HOME: join(dir, "config"),
        WRANGLER_SEND_METRICS: "false",
      },
      stdio: "pipe",
      timeout: 45000,
    },
  );
  const connection = new URL(authzDbUrl());
  connection.username = "renote_prod_workers_writer";
  connection.password = writerPassword;
  const options = convertV4MiniflareOptions({
    modules: true,
    scriptPath: join(dir, "bundle/bot-oauth-clock.js"),
    modulesRoot: join(dir, "bundle"),
    compatibilityDate: "2026-09-10",
    compatibilityFlags: ["global_fetch_strictly_public"],
    cf: false,
    kvNamespaces: ["OAUTH_KV"],
    durableObjects: {
      BOT_OAUTH_STATE: { className: "BotOAuthState", useSQLite: true },
    },
    hyperdrives: { HYPERDRIVE_WRITER: connection.toString() },
    ratelimits: {
      BOT_OAUTH_RATE: {
        namespace_id: "9561",
        simple: { limit: 10000, period: 60 },
      },
      MCP_RATE_IP: {
        namespace_id: "9562",
        simple: { limit: 10000, period: 60 },
      },
      MCP_RATE_READ: {
        namespace_id: "9563",
        simple: { limit: 10000, period: 60 },
      },
      MCP_RATE_WRITE: { namespace_id: "9564", simple: { limit: 20, period: 60 } },
    },
    bindings: {
      BOT_OAUTH_ENABLED: "true",
      BOT_REFRESH_REUSE_REVOKE_ENABLED: "true",
      MCP_ENABLED: "true",
      MCP_READ_ENABLED: "true",
      MCP_CURSOR_SECRET: randomBytes(32).toString("hex"),
      BOT_CONSENT_FRONTEND_ORIGIN: frontend,
      MCP_PUBLIC_ORIGIN: origin,
      BOT_OAUTH_ISSUER: origin,
      FRONTEND_URLS: frontend,
      SUPABASE_URL: "https://fixture.supabase.co",
      SUPABASE_JWT_SECRET: secret,
    },
    outboundService: (request) => {
      const url = new URL(request.url);
      if (url.href === "https://connector.example/client.json") {
        metadataFetches++;
        return Response.json({
          client_id: url.href,
          client_name: "CIMD fixture",
          redirect_uris: [redirect],
          grant_types: ["authorization_code", "refresh_token"],
          response_types: ["code"],
          token_endpoint_auth_method: "none",
        });
      }
      throw new Error("Unexpected outbound fixture request");
    },
  });
  runtimeOptions = {
    ...options,
    resourcePersistencePath: join(dir, "state"),
    handleStructuredLogs: captureOAuthObservation,
    telemetry: { enabled: false },
  };
  mf = new Miniflare(runtimeOptions);
  await mf.ready;
  const registration = await request("/oauth/bot/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      client_name: "Fixture <script>",
      redirect_uris: [redirect],
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
    }),
  });
  assert.equal(registration.status, 201);
  clientId = (await registration.json()).client_id;
});
after(async () => {
  await mf?.dispose();
  db?.client.release();
  if (dir) rmSync(dir, { recursive: true, force: true });
});
async function start(overrides = {}) {
  const verifier = randomBytes(32).toString("base64url");
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirect,
    response_type: "code",
    scope: "tasks:read resume:read tasks:status:update",
    state: "state",
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
    resource: origin + "/mcp",
    ...overrides,
  });
  const response = await request("/oauth/bot/authorize?" + params);
  if (response.status !== 302) return { response };
  const destination = new URL(response.headers.get("location"));
  assert.equal(destination.origin, frontend);
  assert.equal(destination.pathname, "/oauth/bot/consent");
  const id = destination.searchParams.get("request");
  assert.ok(id);
  return { response, id, verifier, client: params.get("client_id") };
}
async function approved(overrides = {}) {
  const offset = oauthObservations.length;
  const flow = await start(overrides);
  assert.equal(flow.response.status, 302);
  const prepared = await management(`consents/${flow.id}/prepare`, {}, owner, {
    "user-agent": "Mozilla/5.0 (Macintosh) PRIVATE_PREPARE_AGENT",
    "sec-fetch-mode": "cors",
  });
  assert.equal(prepared.status, 200);
  const view = await prepared.json();
  const confirmation = await management(`consents/${flow.id}/passkey`, {
    nonce: view.nonce,
    scopes: ["tasks:read"],
  });
  assert.equal(confirmation.status, 200);
  const assertion = ownerKey.assertion((await confirmation.json()).options);
  const decision = await management(
    `consents/${flow.id}/decision`,
    {
      decision: "approve",
      response: assertion,
      nonce: view.nonce,
      scopes: ["tasks:read"],
      lifetime_days: 90,
    },
    owner,
    {
      "user-agent": "Mozilla/5.0 (iPhone) PRIVATE_APPROVE_AGENT",
      "sec-fetch-mode": "cors",
    },
  );
  assert.equal(decision.status, 200);
  const events = await observedSince(offset, (entries) =>
    entries.some(
      (e) => e.action === "consent_approved" && e.result === "success",
    ),
  );
  const creation = events.find((e) => e.action === "connection_created");
  const approval = events.find((e) => e.action === "consent_approved");
  assert.ok(creation);
  assert.equal(creation.request_id, approval.request_id);
  assert.notEqual(creation.request_id, flow.id);
  assert.equal(
    events.find((e) => e.action === "consent_prepared").agent_hint,
    "other_browser",
  );
  for (const event of [creation, approval]) {
    assert.equal(event.agent_hint, "ios");
    assert.equal(event.fetch_hint, "cors");
  }
  assert.doesNotMatch(JSON.stringify(events), /PRIVATE_.*_AGENT/);
  const target = new URL((await decision.json()).redirectTo);
  assert.equal(target.origin + target.pathname, redirect);
  assert.equal(target.searchParams.get("state"), "state");
  return { ...flow, view, code: target.searchParams.get("code") };
}
const exchange = (params) =>
  request("/oauth/bot/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params),
  });
const codeParams = (flow) => ({
  grant_type: "authorization_code",
  code: flow.code,
  code_verifier: flow.verifier,
  client_id: flow.client,
  redirect_uri: redirect,
  resource: origin + "/mcp",
});

async function setClock(now) {
  const response = await request("/__fixture/clock", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ now }),
  });
  assert.equal(response.status, 200);
  await response.arrayBuffer();
  clock = now;
}
async function verified(token) {
  const response = await request("/__fixture/verify", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ token }),
  });
  assert.equal(response.status, 200);
  return (await response.json()).valid;
}
async function snapshot() {
  const sql = (await db.client.query(`SELECT count(*)::int AS connections,
    count(*) FILTER(WHERE revoked_at IS NULL)::int AS unrevoked,
    md5(coalesce(string_agg(id::text || expires_at::text || coalesce(revoked_at::text,''), '|' ORDER BY id),'')) AS state
    FROM bot_connections WHERE supabase_subject=ANY($1::uuid[])`, [[owner, other]])).rows[0];
  const kv = await mf.getKVNamespace("OAUTH_KV");
  const grants = await kv.list({ prefix: "grant:" });
  assert.equal(grants.list_complete, true);
  const tokens = await kv.list({ prefix: "token:" });
  assert.equal(tokens.list_complete, true);
  return { sql, grants: grants.keys.length, tokens: tokens.keys.length,
    grantKeys: createHash("sha256").update(grants.keys.map(k => k.name).sort().join("|")).digest("hex") };
}
async function issued() {
  const flow = await approved();
  const response = await exchange(codeParams(flow));
  assert.equal(response.status, 200);
  return { flow, tokens: await response.json() };
}
async function tokenState(token,operation='inspect') {
  const ns=await mf.getDurableObjectNamespace('BOT_OAUTH_STATE');
  const hash=createHash('sha256').update(token).digest('hex');
  const result=await ns.get(ns.idFromName('token:'+hash)).fetch('https://internal/__fixture/state',{
    method:'POST',body:JSON.stringify({operation}),
  });
  return result.json();
}
const refreshParams = token => ({ grant_type: "refresh_token", refresh_token: token,
  client_id: clientId, resource: origin + "/mcp" });

function noCredentialLogs(values) {
  const logs = JSON.stringify(runtimeMessages);
  for (const value of values) {
    assert.equal(typeof value === "string" && value.length > 0, true, "fixture credential must exist");
    assert.equal(logs.includes(value), false, "OAuth logs must not contain credentials, codes or nonces");
  }
}

test(
  "Bot OAuth observations: expired refresh cannot insert/revive grants; prepare alone never approves",
  { skip: !READY, timeout: 60000 },
  async () => {
    const offset = oauthObservations.length;
    const flow = await approved();
    const code = await exchange(codeParams(flow));
    assert.equal(code.status, 200);
    const tokens = await code.json();
    const rotation = await exchange(refreshParams(tokens.refresh_token));
    assert.equal(rotation.status, 200);
    const rotated = await rotation.json();
    assert.equal((await rpc(tokens.access_token, "tools/list")).status, 200);
    await db.client.query(
      `UPDATE bot_connections SET
    authorized_at=LEAST(authorized_at,clock_timestamp()-interval '2 seconds'),
    expires_at=clock_timestamp()-interval '1 second' WHERE id=$1`,
      [flow.id],
    );
    const connectionSnapshot = async () =>
      (
        await db.client.query(
          "SELECT id,expires_at,revoked_at FROM bot_connections WHERE supabase_subject=$1 ORDER BY id",
          [owner],
        )
      ).rows;
    const before = await connectionSnapshot();
    const beforeState = await snapshot();
    const result = await rpc(tokens.access_token, "tools/call", {
      name: "list_tasks",
      arguments: {},
    });
    assert.ok(result.status === 401 || result.status === 403);
    const refresh = {
      grant_type: "refresh_token",
      refresh_token: rotated.refresh_token,
      client_id: clientId,
      resource: origin + "/mcp",
    };
    assert.equal((await exchange(refresh)).status, 400);
    assert.equal((await exchange(refresh)).status, 400);
    assert.equal((await exchange(refreshParams(rotated.refresh_token))).status, 400);
    assert.equal((await exchange(refreshParams(rotated.refresh_token))).status, 400);
    const expiredState = await snapshot();
    assert.deepEqual(expiredState.sql, beforeState.sql);
    // invalid_grant from the SQL callback cleans up the existing provider grant/tokens.
    assert.equal(expiredState.grants, beforeState.grants - 1);
    assert.equal(expiredState.tokens, beforeState.tokens - 2);
    const pending = await start();
    assert.equal(pending.response.status, 302);
    assert.equal(
      (await management(`consents/${pending.id}/prepare`, {})).status,
      200,
    );
    const denied = await management(
      `consents/${pending.id}/decision`,
      { decision: "approve", nonce: "invalid", scopes: ["tasks:read"] },
      owner,
      {
        "user-agent": "Mozilla/5.0 (Linux; Android) PRIVATE_REJECTED_AGENT",
        // dispatchFetch uses Fetch's cors mode; unsupported raw values are covered in the classifier tests.
        "sec-fetch-mode": "cors",
      },
    );
    assert.equal(denied.status, 400);
    assert.deepEqual(await connectionSnapshot(), before);
    assert.deepEqual(await snapshot(), expiredState);
    const events = await observedSince(offset, (entries) =>
      entries.some(
        (e) => e.action === "consent_approved" && e.result === "rejected",
      ),
    );
    const refusal = events.find(
      (e) => e.action === "consent_approved" && e.result === "rejected",
    );
    assert.equal(refusal.agent_hint, "android");
    assert.equal(refusal.fetch_hint, "cors");
    assert.doesNotMatch(JSON.stringify(events), /PRIVATE_/);
    assert.equal(
      events.filter((e) => e.action === "connection_created").length,
      1,
    );
    assert.ok(
      events.some(
        (e) =>
          e.action === "authorization_code_exchanged" && e.result === "success",
      ),
    );
    assert.ok(
      events.some(
        (e) => e.action === "refresh_exchanged" && e.result === "rejected",
      ),
    );
    for (const value of [
      tokens.access_token,
      tokens.refresh_token,
      rotated.access_token,
      rotated.refresh_token,
      owner,
      flow.id,
      clientId,
      secret,
      writerPassword,
    ]) {
      assert.equal(
        JSON.stringify(events).includes(value),
        false,
        "OAuth observations must not contain credentials or account/grant/client identifiers",
      );
    }
  },
);
async function rpc(access, method, params = {}) {
  return request("/mcp", {
    method: "POST",
    headers: {
      authorization: `Bearer ${access}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2025-11-25",
      "mcp-method": method,
      ...(method === "tools/call" ? { "mcp-name": params.name } : {}),
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
}
async function rpcBody(response) {
  const raw = await response.text();
  if (response.headers.get("content-type")?.includes("text/event-stream")) {
    const data = raw
      .split("\n")
      .filter((line) => line.startsWith("data: "))
      .map((line) => JSON.parse(line.slice(6)));
    assert.ok(data.length > 0, "RPC response must contain a data frame");
    return data.at(-1);
  }
  return JSON.parse(raw);
}

test("Bot OAuth runtime: provider access TTL and absolute lifetime reject opaque access without waiting", { skip: !READY, timeout: 60000 }, async () => {
  const { flow, tokens } = await issued();
  const credentials = [flow.code, flow.view.nonce, tokens.access_token, tokens.refresh_token];
  const before = await snapshot();
  try {
    assert.equal(tokens.expires_in, 600);
    assert.equal(await verified(tokens.access_token), true);
    await setClock(Date.now() + 601000);
    assert.equal(await verified(tokens.access_token), false);
    const expired = await rpc(tokens.access_token, "tools/call", { name: "list_tasks", arguments: {} });
    assert.equal(expired.status, 401);
    assert.equal(expired.headers.get("www-authenticate"), `Bearer error="invalid_token", resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp"`);
    assert.deepEqual(await snapshot(), before);
  } finally { await setClock(); }

  // Keep the provider's 30-day idle window alive while approaching the 90-day bound.
  const absolute = Number((await db.client.query("SELECT extract(epoch FROM expires_at)*1000 AS expiry FROM bot_connections WHERE id=$1", [flow.id])).rows[0].expiry);
  const base = absolute - 90 * 86400000;
  let current = tokens;
  try {
    for (const day of [29, 58, 87]) {
      await setClock(base + day * 86400000);
      const response = await exchange(refreshParams(current.refresh_token));
      assert.equal(response.status, 200);
      current = await response.json();
      credentials.push(current.access_token, current.refresh_token);
    }
    await setClock(absolute - 120000);
    const response = await exchange(refreshParams(current.refresh_token));
    assert.equal(response.status, 200);
    current = await response.json();
    credentials.push(current.access_token, current.refresh_token);
    assert.equal(current.expires_in, 120, "access TTL must be capped by the remaining absolute lifetime");
    assert.equal(await verified(current.access_token), true);
    const state = await snapshot();
    await setClock(absolute + 1);
    assert.equal(await verified(current.access_token), false);
    // Isolate localBotVerifier's absolute guard from the provider TTL check:
    // only this disposable KV fixture gets an artificially extended token expiry.
    const kv = await mf.getKVNamespace("OAUTH_KV");
    const keys = await kv.list({ prefix: `token:${flow.id}:` });
    const entries = await Promise.all(keys.keys.map(async key => ({ key: key.name, data: await kv.get(key.name, "json") })));
    const latest = entries.sort((a, b) => b.data.expiresAt - a.data.expiresAt)[0];
    assert.equal(Boolean(latest), true);
    await kv.put(latest.key, JSON.stringify({ ...latest.data, expiresAt: Math.ceil(absolute / 1000) + 600 }));
    const independent = await request("/__fixture/verify", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: current.access_token }),
    });
    const bounds = await independent.json();
    assert.equal(bounds.providerValid, true);
    assert.equal(bounds.valid, false);
    assert.equal((await rpc(current.access_token, "tools/call", { name: "list_tasks", arguments: {} })).status, 401);
    assert.equal((await exchange(refreshParams(current.refresh_token))).status, 400);
    assert.deepEqual(await snapshot(), state);
  } finally { await setClock(); }
  noCredentialLogs(credentials);
});

test("Bot OAuth runtime: refresh reuse revokes the whole grant before and after the newer generation", { skip: !READY, timeout: 60000 }, async () => {
 for (const advance of [false,true]) {
  const { flow, tokens } = await issued();
  const first = await exchange(refreshParams(tokens.refresh_token));
  assert.equal(first.status, 200);
  const rotated = await first.json();
  let newest=rotated;
  if(advance){const next=await exchange(refreshParams(rotated.refresh_token));assert.equal(next.status,200);newest=await next.json()}
  const unaffected=await issued();
  const beforeOld=await snapshot();
  assert.equal((await exchange(refreshParams(tokens.refresh_token))).status, 400);
  assert.equal((await rpc(unaffected.tokens.access_token,'tools/list')).status,200);
  assert.equal((await rpc(newest.access_token,'tools/list')).status,401);
  assert.match((await rpc(newest.access_token,'tools/list')).headers.get('www-authenticate'),/error="invalid_token"/);
  assert.equal((await snapshot()).sql.connections,beforeOld.sql.connections);
  assert.equal((await snapshot()).sql.unrevoked,beforeOld.sql.unrevoked-1);
  const state = await snapshot();
  for (const value of [tokens.refresh_token, rotated.refresh_token, newest.refresh_token]) {
    assert.equal((await exchange(refreshParams(value))).status, 400);
    assert.deepEqual(await snapshot(), state);
  }
  noCredentialLogs([flow.code, flow.view.nonce, tokens.access_token, tokens.refresh_token,
    rotated.access_token, rotated.refresh_token, newest.access_token, newest.refresh_token]);
  assert.equal((await db.client.query("SELECT count(*)::int n FROM audit_logs WHERE action='bot.refresh_reuse_revoked' AND request_id=$1",[flow.id])).rows[0].n,1);
 }
});

test("Bot OAuth runtime: another account cannot decide a prepared consent; denial and interruptions never create grants", { skip: !READY, timeout: 60000 }, async () => {
  const flow = await start();
  const prepared = await management(`consents/${flow.id}/prepare`, {});
  assert.equal(prepared.status, 200);
  const view = await prepared.json();
  const challenge = await management(`consents/${flow.id}/passkey`, { nonce: view.nonce, scopes: ["tasks:read"] });
  assert.equal(challenge.status, 200);
  const before = await snapshot();
  const wrongActor = await management(`consents/${flow.id}/decision`, {
    decision: "approve", nonce: view.nonce, scopes: ["tasks:read"], response: ownerKey.assertion((await challenge.json()).options), lifetime_days: 90,
  }, other);
  assert.equal(wrongActor.status, 400);
  assert.deepEqual(await snapshot(), before);

  for (const kind of ["deny", "expiry", "missing-proof", "invalid-proof", "unavailable-deny"]) {
    const pending = await start();
    const response = await management(`consents/${pending.id}/prepare`, {});
    assert.equal(response.status, 200);
    const consent = await response.json();
    const state = await snapshot();
    try {
      if (kind === "expiry") {
        await setClock(consent.expiresAt + 1);
        assert.equal((await management(`consents/${pending.id}/prepare`, {})).status, 400);
      } else {
        if (kind === "unavailable-deny") await mf.setOptions({ ...runtimeOptions,
          workers: runtimeOptions.workers.map(worker => ({ ...worker, config: { ...worker.config,
            env: { ...worker.config.env, MCP_READ_ENABLED: { type: "text", value: "false" } },
          } })),
        });
        const deny = kind === "deny" || kind === "unavailable-deny";
        const result = await management(`consents/${pending.id}/decision`, {
          nonce: consent.nonce, decision: deny ? "deny" : "approve", scopes: deny ? [] : ["tasks:read"],
          ...(kind === "invalid-proof" ? { response: { id: "fixture-invalid" }, lifetime_days: 90 } : {}),
        });
        assert.equal(result.status, deny ? 200 : 400);
        if (deny) {
          const target = new URL((await result.json()).redirectTo);
          assert.equal(target.searchParams.has("code"), false);
          assert.equal(target.searchParams.get("error"), "access_denied");
        }
      }
      assert.deepEqual(await snapshot(), state);
    } finally {
      if (kind === "unavailable-deny") await mf.setOptions(runtimeOptions);
      await setClock();
    }
    noCredentialLogs([consent.nonce]);
  }
  noCredentialLogs([view.nonce]);
});
test(
  "Bot OAuth runtime: consent, concurrent code exchange, owner read, refresh and revocation",
  { skip: !READY, timeout: 60000 },
  async () => {
    const flow = await approved();
    const repeats = await Promise.all([
      exchange(codeParams(flow)),
      exchange(codeParams(flow)),
    ]);
    assert.deepEqual(
      repeats.map((r) => r.status).sort(),
      [200, 400],
    );
    const tokens = await repeats.find((r) => r.status === 200).json();
    const connections = await management("connections");
    assert.equal(connections.status, 200);
    const connection = (await connections.json()).connections.find(item => item.id === flow.id);
    assert.equal(connection.client_name, "Fixture <script>");
    assert.equal(connection.redirect_host, "client.example");
    assert.equal(tokens.scope, "tasks:read");
    assert.ok(tokens.refresh_token);
    const listed = await rpc(tokens.access_token, "tools/list");
    assert.equal(listed.status, 200);
    assert.deepEqual(
      (await rpcBody(listed)).result.tools.map((t) => t.name),
      ["list_tasks"],
    );
    const tasks = await rpc(tokens.access_token, "tools/call", {
      name: "list_tasks",
      arguments: {},
    });
    assert.equal(tasks.status, 200);
    const result = JSON.parse((await rpcBody(tasks)).result.content[0].text);
    assert.equal(result.items.length, 1);
    assert.equal(
      (
        await request("/api/v1/tasks", {
          headers: { authorization: `Bearer ${tokens.access_token}` },
        })
      ).status,
      401,
    );
    assert.equal(
      (
        await management(`consents/${flow.id}/decision`, {
          decision: "approve",
          nonce: flow.view.nonce,
          scopes: ["tasks:read"],
        })
      ).status,
      400,
    );
    const refresh = {
      grant_type: "refresh_token",
      refresh_token: tokens.refresh_token,
      client_id: clientId,
      resource: origin + "/mcp",
    };
    const rotation = await exchange(refresh);
    assert.equal(rotation.status,200);
    const rotated = await rotation.json();
    const outsider = await management("connections", undefined, other);
    assert.equal((await outsider.json()).connections.length, 0);
    assert.equal(
      (await management(`connections/${flow.id}/revoke`, {}, other)).status,
      200,
    );
    assert.equal((await rpc(rotated.access_token, "tools/list")).status, 200);
    const revoke = await management(`connections/${flow.id}/revoke`, {});
    assert.equal(revoke.status, 200);
    assert.equal((await revoke.json()).revoked, true);
    const after = await rpc(rotated.access_token, "tools/call", {
      name: "list_tasks",
      arguments: {},
    });
    assert.ok(after.status === 401 || after.status === 403);
    const state = await snapshot();
    const originalAccess = await rpc(tokens.access_token, "tools/call", { name: "list_tasks", arguments: {} });
    assert.ok(originalAccess.status === 401 || originalAccess.status === 403);
    assert.equal((await exchange(refresh)).status, 400);
    assert.equal(
      (await exchange({ ...refresh, refresh_token: rotated.refresh_token }))
        .status,
      400,
    );
    assert.deepEqual(await snapshot(), state);
    noCredentialLogs([flow.code, flow.view.nonce, tokens.access_token, tokens.refresh_token,
      rotated.access_token, rotated.refresh_token]);
  },
);
test(
  "Bot OAuth runtime: modified redirect, PKCE, nonce, scope, other account and denial fail closed",
  { skip: !READY, timeout: 60000 },
  async () => {
    for (const [override, expected] of [
      [{ redirect_uri: "https://evil.example/callback" }, "invalid_request"],
      [{ code_challenge_method: "plain" }, "invalid_request"],
      [{ resource: "https://evil.example/mcp" }, "invalid_target"],
      [{ code_challenge: "short" }, "invalid_request"],
      [{ scope: "unsupported:scope" }, "invalid_scope"],
    ]) {
      const { response } = await start(override);
      assert.equal(response.status, 400);
      assert.equal((await response.json()).error, expected);
    }
    const flow = await start();
    const view = await (
      await management(`consents/${flow.id}/prepare`, {})
    ).json();
    assert.equal(
      (await management(`consents/${flow.id}/prepare`, {}, other)).status,
      400,
    );
    for (const body of [
      { decision: "approve", nonce: "wrong", scopes: ["tasks:read"], lifetime_days: 90 },
      {
        decision: "approve",
        nonce: view.nonce,
        scopes: ["documents:draft:create"],
        lifetime_days: 90,
      },
      {
        decision: "approve",
        nonce: view.nonce,
        scopes: ["tasks:read"],
        redirectUri: "https://evil.example",
        lifetime_days: 90,
      },
    ])
      assert.equal(
        (await management(`consents/${flow.id}/decision`, body)).status,
        400,
      );
    const denied = await management(`consents/${flow.id}/decision`, {
      decision: "deny",
      nonce: view.nonce,
      scopes: [],
    });
    assert.equal(denied.status, 200);
    const target = new URL((await denied.json()).redirectTo);
    assert.equal(target.origin + target.pathname, redirect);
    assert.equal(target.searchParams.get("error"), "access_denied");
    assert.equal(target.searchParams.has("code"), false);
  },
);
test(
  "Bot OAuth runtime: discovery and CIMD stay canonical and private metadata is refused",
  { skip: !READY, timeout: 60000 },
  async () => {
    const metadata = await request("/.well-known/oauth-authorization-server");
    assert.equal(metadata.status, 200);
    assert.equal((await metadata.json()).issuer, origin);
    assert.equal(
      (await start({ client_id: "https://connector.example/client.json" }))
        .response.status,
      302,
    );
    assert.ok(metadataFetches > 0);
    const before = metadataFetches;
    assert.equal(
      (await start({ client_id: "http://127.0.0.1/client.json" })).response
        .status,
      400,
    );
    assert.equal(metadataFetches, before);
  },
);

test(
  "Bot passkey runtime: stale sign-in is refused; after a Google re-login, same-session signed TOTP aal2 bootstraps; existing key protects addition/removal and consent",
  { skip: !READY, timeout: 60000 },
  async () => {
    const a = authenticator("app.example"),
      b = authenticator("app.example"),
      nowSeconds = () => Math.floor(Date.now() / 1000),
      // A refreshed session whose Google sign-in is older than 10 minutes, even after TOTP (aal2).
      stale = {
        session_id: crypto.randomUUID(),
        aal: "aal2",
        amr: [
          { method: "oauth", timestamp: nowSeconds() - 601 },
          { method: "totp", timestamp: nowSeconds() },
        ],
      },
      // Signing in with Google again: new session, fresh oauth amr.
      old = {
        session_id: crypto.randomUUID(),
        amr: [{ method: "oauth", timestamp: nowSeconds() }],
      };
    const api = (path, body, claims = old) =>
      management(`passkeys/${path}`, body, other, {}, claims);
    const refused = await api("registration/start", {}, stale);
    assert.equal(refused.status, 400);
    assert.equal((await refused.json()).error.code, "recent_login_required");
    const start = await api("registration/start", {});
    assert.equal(start.status, 200);
    const first = await start.json();
    assert.equal(
      (await api("registration/authorize", { flowId: first.flowId })).status,
      400,
    );
    const retry = await (await api("registration/start", {})).json();
    await new Promise((resolve) => setTimeout(resolve, 1100));
    // A fresh password on a new session no longer bootstraps by default (置き換え).
    const password = {
      session_id: crypto.randomUUID(),
      amr: [{ method: "password", timestamp: Math.floor(Date.now() / 1000) }],
    };
    assert.equal(
      (await api("registration/authorize", { flowId: retry.flowId }, password))
        .status,
      400,
    );
    const totpRetry = await (await api("registration/start", {})).json();
    await new Promise((resolve) => setTimeout(resolve, 1100));
    // Supabase MFA verify upgrades the same session to aal2 with a new amr "totp" entry.
    const fresh = {
      session_id: old.session_id,
      aal: "aal2",
      amr: [
        old.amr[0],
        { method: "totp", timestamp: Math.floor(Date.now() / 1000) },
      ],
    };
    const authorization = await api(
      "registration/authorize",
      { flowId: totpRetry.flowId },
      fresh,
    );
    assert.equal(authorization.status, 200);
    const enrollment = await authorization.json();
    const finish = await api(
      "registration/finish",
      { flowId: totpRetry.flowId, response: a.registration(enrollment.options) },
      fresh,
    );
    assert.equal(finish.status, 200);
    const list = await (await management("passkeys", undefined, other)).json();
    assert.equal(list.keys.length, 1);
    assert.equal(list.bootstrapped, true);
    assert.doesNotMatch(
      JSON.stringify(list),
      new RegExp(a.record.credentialId),
    );
    const addition = await (await api("registration/start", {}, fresh)).json();
    assert.equal(addition.authorization, "passkey");
    const allowed = await api(
      "registration/authorize",
      { flowId: addition.flowId, response: a.assertion(addition.options) },
      fresh,
    );
    assert.equal(allowed.status, 200);
    await restartRuntime();
    const added = await api(
      "registration/finish",
      {
        flowId: addition.flowId,
        response: b.registration((await allowed.json()).options),
      },
      fresh,
    );
    assert.equal(added.status, 200);
    const keys = (await (await management("passkeys", undefined, other)).json())
      .keys;
    assert.equal(keys.length, 2);
    const flow = await startConsentForOther();
    const challenge = await management(
      `consents/${flow.id}/passkey`,
      { nonce: flow.view.nonce, scopes: ["tasks:read"] },
      other,
    );
    assert.equal(challenge.status, 200);
    const proof = a.assertion((await challenge.json()).options);
    const removal = await (
      await api("removal/start", { keyId: list.keys[0].id }, fresh)
    ).json();
    assert.equal(
      (
        await api(
          "removal/finish",
          { flowId: removal.flowId, response: b.assertion(removal.options) },
          fresh,
        )
      ).status,
      200,
    );
    const decision = await management(
      `consents/${flow.id}/decision`,
      {
        decision: "approve",
        nonce: flow.view.nonce,
        scopes: ["tasks:read"],
        response: proof,
        lifetime_days: 90,
      },
      other,
    );
    assert.equal(decision.status, 400);
    assert.equal(
      (
        await db.client.query(
          "SELECT count(*)::int AS count FROM bot_connections WHERE supabase_subject=$1",
          [other],
        )
      ).rows[0].count,
      0,
    );
    const keyLeft = (
      await (await management("passkeys", undefined, other)).json()
    ).keys[0];
    const last = await (
      await api("removal/start", { keyId: keyLeft.id }, fresh)
    ).json();
    assert.equal(
      (
        await api(
          "removal/finish",
          { flowId: last.flowId, response: b.assertion(last.options) },
          fresh,
        )
      ).status,
      200,
    );
    assert.equal((await api("registration/start", {}, fresh)).status, 400);
  },
);
async function startConsentForOther() {
  const flow = await start();
  const view = await (
    await management(`consents/${flow.id}/prepare`, {}, other)
  ).json();
  return { ...flow, view };
}

test(
  "Bot passkey runtime: cold restart keeps challenge single-use across concurrent consent attempts",
  { skip: !READY, timeout: 60000 },
  async () => {
    const flow = await start();
    const view = await (
      await management(`consents/${flow.id}/prepare`, {})
    ).json();
    const confirmation = await management(`consents/${flow.id}/passkey`, {
      nonce: view.nonce,
      scopes: ["tasks:read"],
    });
    assert.equal(confirmation.status, 200);
    const assertion = ownerKey.assertion((await confirmation.json()).options);
    await restartRuntime();
    const body = {
      decision: "approve",
      nonce: view.nonce,
      scopes: ["tasks:read"],
      response: assertion,
      lifetime_days: 90,
    };
    const results = await Promise.all([
      management(`consents/${flow.id}/decision`, body),
      management(`consents/${flow.id}/decision`, body),
    ]);
    assert.deepEqual(results.map((r) => r.status).sort(), [200, 400]);
    assert.equal(
      (
        await db.client.query(
          "SELECT count(*)::int AS count FROM bot_connections WHERE id=$1",
          [flow.id],
        )
      ).rows[0].count,
      1,
    );
  },
);


test("Bot OAuth runtime: displayed names are normalized once; nameless clients retain NULL metadata", {skip: !READY, timeout: 60000}, async () => {
  for (const [name, expected] of [[" Mu\u2028se\u2029\n\u202e" + "x".repeat(100), "Muse" + "x".repeat(60)], [undefined, null]]) {
    const registration = await request("/oauth/bot/register", {
      method: "POST", headers: {"content-type": "application/json"},
      body: JSON.stringify({...(name === undefined ? {} : {client_name: name}), redirect_uris: [redirect], token_endpoint_auth_method: "none", grant_types: ["authorization_code", "refresh_token"], response_types: ["code"]}),
    });
    assert.equal(registration.status, 201);
    const client = (await registration.json()).client_id;
    const flow = await approved({client_id: client});
    const exchangeResult = await exchange(codeParams(flow));
    assert.equal(exchangeResult.status, 200);
    const tokens = await exchangeResult.json();
    const list = await management("connections");
    const item = (await list.json()).connections.find(item => item.id === flow.id);
    assert.equal(item.client_name, expected);
    assert.equal(item.redirect_host, "client.example");
    noCredentialLogs([flow.code, flow.view.nonce, tokens.access_token, tokens.refresh_token]);
  }
});

test('Bot OAuth runtime: simultaneous reuse and a racing newer generation cannot revive SQL access', {skip:!READY,timeout:60000},async()=>{
 for(const race of [false,true]){
  const {flow,tokens}=await issued();
  let newer;
  if(race){const r=await exchange(refreshParams(tokens.refresh_token));assert.equal(r.status,200);newer=await r.json()}
  const rs=await Promise.all([exchange(refreshParams(tokens.refresh_token)),exchange(refreshParams(race?newer.refresh_token:tokens.refresh_token))]);
  if(!race)assert.deepEqual(rs.map(r=>r.status).sort(),[200,400]);
  else assert.equal(rs[0].status,400);
  const credentials=[tokens.access_token,tokens.refresh_token];
  for(const r of rs){if(r.status===200){const pair=await r.json();credentials.push(pair.access_token,pair.refresh_token);assert.equal((await rpc(pair.access_token,'tools/list')).status,401);assert.equal((await exchange(refreshParams(pair.refresh_token))).status,400)}else await r.arrayBuffer()}
  assert.equal((await rpc(tokens.access_token,'tools/list')).status,401);
  assert.ok((await db.client.query('SELECT revoked_at FROM bot_connections WHERE id=$1',[flow.id])).rows[0].revoked_at);
  assert.equal((await db.client.query("SELECT count(*)::int n FROM audit_logs WHERE request_id=$1 AND action='bot.refresh_reuse_revoked'",[flow.id])).rows[0].n,1);
  noCredentialLogs(credentials);
 }
});

test('Bot OAuth runtime: legacy spent-only remains outside grant revocation after more than 30 days', {skip:!READY,timeout:60000},async()=>{
 const {flow,tokens}=await issued(),base=Date.now();
 let result=await exchange(refreshParams(tokens.refresh_token));assert.equal(result.status,200);let current=await result.json();
 await tokenState(tokens.refresh_token,'legacy');
 try{
  for(const days of [20,32]){await setClock(base+days*86400000);result=await exchange(refreshParams(current.refresh_token));assert.equal(result.status,200);current=await result.json()}
  const before=await snapshot();assert.equal((await exchange(refreshParams(tokens.refresh_token))).status,400);assert.deepEqual(await snapshot(),before);
  assert.equal((await rpc(current.access_token,'tools/list')).status,200);
  assert.equal((await db.client.query('SELECT revoked_at FROM bot_connections WHERE id=$1',[flow.id])).rows[0].revoked_at,null);
 }finally{await setClock()}
});

test('Bot OAuth runtime: forged refresh twice and authorization-code replay never revoke a valid connection', {skip:!READY,timeout:60000},async()=>{
 const {flow,tokens}=await issued();
 const forged=tokens.refresh_token.slice(0,-1)+(tokens.refresh_token.endsWith('x')?'y':'x');
 for(let i=0;i<2;i++){assert.equal((await exchange(refreshParams(forged))).status,400);assert.equal((await exchange(codeParams(flow))).status,400)}
 assert.equal((await rpc(tokens.access_token,'tools/list')).status,200);
 assert.equal((await exchange(refreshParams(tokens.refresh_token))).status,200);
 assert.equal((await db.client.query('SELECT revoked_at FROM bot_connections WHERE id=$1',[flow.id])).rows[0].revoked_at,null);
 noCredentialLogs([forged,flow.id,createHash('sha256').update(forged).digest('hex')]);
});

test('Bot OAuth runtime: production paused/read/write smoke matches real metadata; existing read grants never gain write scopes', {skip:!READY,timeout:60000},async()=>{
 const {tokens}=await issued();
 const source=JSON.parse(readFileSync(new URL('../wrangler.test.jsonc',import.meta.url),'utf8'));
 try{
  for(const mode of ['paused','read','write']){
   const config=structuredClone(source),vars=config.env.production.vars;
   Object.assign(vars,{BOT_OAUTH_ENABLED:String(mode!=='paused'),MCP_ENABLED:String(mode!=='paused'),
    MCP_READ_ENABLED:String(mode!=='paused'),MCP_WRITE_ENABLED:String(mode==='write'),MCP_AUDIT_POLICY_APPROVED:String(mode==='write')});
   const profile=productionBotProfile(config);assert.equal(profile.mode,mode);
   await mf.setOptions({...runtimeOptions,workers:runtimeOptions.workers.map(worker=>{
    const env={...worker.config.env};
    for(const key of ['BOT_OAUTH_ENABLED','MCP_ENABLED','MCP_READ_ENABLED','MCP_WRITE_ENABLED','MCP_AUDIT_POLICY_APPROVED','MCP_BOT_REQUESTS_ENABLED','BOT_REQUESTS_UI_ENABLED','BOT_REQUEST_ASSIGNEES_ENABLED','MCP_DOCUMENT_READ_ENABLED','BOT_REQUEST_MUSE_ENABLED','MCP_BOT_REQUEST_CREATE_ENABLED'])env[key]={type:'text',value:vars[key]};
    return {...worker,config:{...worker.config,env}};
   })});
   await smokeBotProfile(origin,origin,profile,(url,init)=>request(new URL(url).pathname,init),async()=>{});
  }
  const tools=await rpc(tokens.access_token,'tools/list');assert.equal(tools.status,200);
  // issued() explicitly consents to tasks:read only, even when more scopes were requested.
  assert.deepEqual((await rpcBody(tools)).result.tools.map(t=>t.name),['list_tasks']);
  const flow=await start({scope:'tasks:read resume:read documents:draft:create tasks:status:update'});
  assert.equal(flow.response.status,302);
  const prepared=await management(`consents/${flow.id}/prepare`,{});assert.equal(prepared.status,200);
  assert.deepEqual((await prepared.json()).availableScopes.sort(),['documents:draft:create','resume:read','tasks:read','tasks:status:update']);
 }finally{await mf.setOptions(runtimeOptions)}
});

test('Bot OAuth runtime: SQL failure returns OAuth 503 and a durable alarm completes revocation after restart', {skip:!READY,timeout:60000},async()=>{
 const logOffset=oauthObservations.length;
 const {flow,tokens}=await issued();const rotated=await exchange(refreshParams(tokens.refresh_token));assert.equal(rotated.status,200);const current=await rotated.json();
 const before=await snapshot();
 await db.client.query(`CREATE FUNCTION public._fail_reuse_revoke() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'fixture SQL unavailable';END $$;CREATE TRIGGER _fail_reuse_revoke BEFORE UPDATE OF revoked_at ON bot_connections FOR EACH ROW EXECUTE FUNCTION public._fail_reuse_revoke()`);
 try{
  const result=await exchange(refreshParams(tokens.refresh_token));assert.equal(result.status,503);assert.equal((await result.json()).error,'temporarily_unavailable');
  assert.deepEqual(await snapshot(),before);assert.equal((await tokenState(tokens.refresh_token)).pending,true);
 }finally{await db.client.query('DROP TRIGGER _fail_reuse_revoke ON bot_connections;DROP FUNCTION public._fail_reuse_revoke()')}
 await observedSince(logOffset,entries=>entries.some(e=>e.action==='refresh_reuse_pending'));
 await restartRuntime();await setReuseFlag('false');
 try{
  const state=await tokenState(tokens.refresh_token,'alarm');assert.equal(state.pending,false);assert.equal(state.spent,true);
  assert.equal((await rpc(current.access_token,'tools/list')).status,401);assert.equal((await exchange(refreshParams(current.refresh_token))).status,400);
  assert.equal((await db.client.query("SELECT count(*)::int n FROM audit_logs WHERE request_id=$1 AND action='bot.refresh_reuse_revoked'",[flow.id])).rows[0].n,1);
 }finally{await mf.setOptions(runtimeOptions)}
});

test('Bot OAuth runtime: default/off replays stay 400 and keep the latest grant usable without refresh-reuse SQL', {skip:!READY,timeout:60000},async()=>{
 // Prove the Release-safe path against an actual missing table/function, not a permissive SQL mock.
 await db.client.query('DROP FUNCTION public.flush_bot_refresh_reuse_audit(uuid);DROP TABLE public.bot_refresh_reuse_outbox');
 try{
  for(const flag of [undefined,'false','TRUE']){
   await setReuseFlag(flag);
   const {flow,tokens}=await issued();
   const first=await exchange(refreshParams(tokens.refresh_token));assert.equal(first.status,200);const current=await first.json();
   assert.equal((await tokenState(tokens.refresh_token)).binding,true);
   const before=await snapshot(),offset=oauthObservations.length;
   const reused=await exchange(refreshParams(tokens.refresh_token));assert.equal(reused.status,400);assert.equal((await reused.json()).error,'invalid_grant');
   assert.deepEqual(await snapshot(),before);
   assert.equal((await tokenState(tokens.refresh_token)).pending,false);
   assert.equal((await rpc(current.access_token,'tools/list')).status,200);
   const next=await exchange(refreshParams(current.refresh_token));assert.equal(next.status,200);await next.arrayBuffer();
   await observedSince(offset,entries=>entries.some(e=>e.action==='refresh_exchanged'));
   assert.equal(oauthObservations.slice(offset).some(e=>e.action==='refresh_reuse_pending'||e.action==='refresh_reuse_revoked'),false);
   assert.equal((await db.client.query('SELECT revoked_at FROM bot_connections WHERE id=$1',[flow.id])).rows[0].revoked_at,null);
   assert.equal((await management(`connections/${flow.id}/revoke`,{})).status,200);
   assert.equal((await rpc(current.access_token,'tools/list')).status,401);
  }
 }finally{
  await db.client.query(readFileSync(new URL('../sql/bot-refresh-reuse-production.sql',import.meta.url),'utf8'));
  await mf.setOptions(runtimeOptions);
 }
});

test('Bot OAuth runtime: already manually revoked connections emit no refresh-reuse success log', {skip:!READY,timeout:60000},async()=>{
 const {flow,tokens}=await issued();const rotated=await exchange(refreshParams(tokens.refresh_token));assert.equal(rotated.status,200);await rotated.arrayBuffer();
 assert.equal((await management(`connections/${flow.id}/revoke`,{})).status,200);
 const offset=oauthObservations.length;assert.equal((await exchange(refreshParams(tokens.refresh_token))).status,400);
 const logs=await observedSince(offset,entries=>entries.some(e=>e.action==='refresh_exchanged'));
 assert.equal(logs.some(e=>e.action==='refresh_reuse_revoked'),false);
});

test('Bot OAuth runtime: audit-only or provider-only failure survives restart; alarm keeps spent state and finishes once', {skip:!READY,timeout:60000},async()=>{
 for(const fault of ['audit','provider']){
  const {flow,tokens}=await issued();const result=await exchange(refreshParams(tokens.refresh_token));assert.equal(result.status,200);const current=await result.json();
  if(fault==='audit')await db.client.query(`CREATE FUNCTION public._fail_reuse_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action='bot.refresh_reuse_revoked' THEN RAISE EXCEPTION 'fixture audit unavailable';END IF;RETURN NEW;END $$;CREATE TRIGGER _fail_reuse_audit BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION public._fail_reuse_audit()`);
  else await tokenState(tokens.refresh_token,'provider-failure');
  try{
   const reused=await exchange(refreshParams(tokens.refresh_token));assert.equal(reused.status,400);await reused.arrayBuffer();
   assert.equal((await tokenState(tokens.refresh_token)).pending,true);
   assert.equal((await rpc(current.access_token,'tools/list')).status,401);
   await restartRuntime();
   if(fault==='audit'){
    await tokenState(tokens.refresh_token,'expire-retention');
    const pending=await tokenState(tokens.refresh_token,'alarm');assert.equal(pending.pending,true);assert.equal(pending.spent,true);
   }
  }finally{if(fault==='audit')await db.client.query('DROP TRIGGER _fail_reuse_audit ON audit_logs;DROP FUNCTION public._fail_reuse_audit()')}
  const state=await tokenState(tokens.refresh_token,'alarm');assert.deepEqual(state,{spent:fault!=='audit',binding:fault!=='audit',pending:false});
  for(let i=0;i<2;i++)assert.equal((await exchange(refreshParams(tokens.refresh_token))).status,400);
  assert.equal((await db.client.query("SELECT count(*)::int n FROM audit_logs WHERE request_id=$1 AND action='bot.refresh_reuse_revoked'",[flow.id])).rows[0].n,1);
  noCredentialLogs([tokens.refresh_token,current.access_token,current.refresh_token]);
 }
 const entry=oauthObservations.find(e=>e.action==='refresh_reuse_revoked');
 assert.deepEqual(Object.keys(entry).sort(),['action','event','result','target_type']);
});

test('Bot OAuth runtime: opt-in Muse scopes reach both metadata and consent without enlarging existing grants', {skip:!READY,timeout:60000},async()=>{
  const {tokens}=await issued();
  const flags={MCP_ENABLED:'true',MCP_READ_ENABLED:'true',MCP_WRITE_ENABLED:'true',MCP_AUDIT_POLICY_APPROVED:'true',MCP_BOT_REQUESTS_ENABLED:'true',BOT_REQUEST_ASSIGNEES_ENABLED:'true',BOT_REQUEST_MUSE_ENABLED:'true',MCP_DOCUMENT_READ_ENABLED:'true',MCP_BOT_REQUEST_CREATE_ENABLED:'true'};
  const configure=async values=>mf.setOptions({...runtimeOptions,workers:runtimeOptions.workers.map(worker=>{
    const env={...worker.config.env};for(const [key,value] of Object.entries(values))env[key]={type:'text',value};
    return {...worker,config:{...worker.config,env}};
  })});
  try{
    await configure(flags);
    for(const path of ['/.well-known/oauth-authorization-server','/.well-known/oauth-protected-resource/mcp']){
      const response=await request(path);assert.equal(response.status,200);const metadata=await response.json();
      assert.ok(metadata.scopes_supported.includes('documents:read'));assert.ok(metadata.scopes_supported.includes('bot_requests:create'));
    }
    const flow=await start({scope:'tasks:read documents:read bot_requests:create'});assert.equal(flow.response.status,302);
    const prepared=await management(`consents/${flow.id}/prepare`,{});assert.equal(prepared.status,200);
    assert.deepEqual((await prepared.json()).availableScopes.sort(),['bot_requests:create','documents:read','tasks:read']);
    const tools=await rpc(tokens.access_token,'tools/list');assert.deepEqual((await rpcBody(tools)).result.tools.map(t=>t.name),['list_tasks']);
    await configure({...flags,MCP_DOCUMENT_READ_ENABLED:'false',MCP_BOT_REQUEST_CREATE_ENABLED:'false'});
    for(const scope of ['documents:read','bot_requests:create']){
      const rejected=await start({scope});assert.equal(rejected.response.status,400);assert.equal((await rejected.response.json()).error,'invalid_scope');
    }
  }finally{await mf.setOptions(runtimeOptions);}
});

test("decision SQL failure identifies the save stage, rolls back proof and revokes the grant without replay", {skip:!READY,timeout:60000}, async () => {
  const flow=await start();
  const view=await (await management(`consents/${flow.id}/prepare`,{})).json();
  const challenge=await management(`consents/${flow.id}/passkey`,{nonce:view.nonce,scopes:["tasks:read"]});
  assert.equal(challenge.status,200);
  const savedCounter = async () => Number((await db.client.query(
    "SELECT counter FROM bot_passkey_credentials WHERE id=$1", [ownerKey.record.id],
  )).rows[0].counter);
  const counter = await savedCounter();
  const assertion=ownerKey.assertion((await challenge.json()).options, {counter:counter+1});
  const state=await snapshot();
  await db.client.query(`CREATE FUNCTION public._fail_consent_save() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'PRIVATE_SQL_DETAIL' USING ERRCODE='42501';END $$;
    CREATE TRIGGER _fail_consent_save BEFORE INSERT ON bot_connections FOR EACH ROW EXECUTE FUNCTION public._fail_consent_save()`);
  try {
    const body={decision:"approve",nonce:view.nonce,scopes:["tasks:read"],response:assertion,lifetime_days:90};
    const response=await management(`consents/${flow.id}/decision`,body);
    assert.equal(response.status,503);
    const result=await response.json();
    assert.equal(result.error.code,"temporarily_unavailable");
    assert.deepEqual(result.error.details,{stage:"connection_save",reason:"db_permissions"});
    assert.doesNotMatch(JSON.stringify(result),/PRIVATE_|42501/);
    assert.deepEqual(await snapshot(),state);
    assert.equal(await savedCounter(),counter, "credential proof update rolls back with the failed INSERT");
    assert.equal((await management(`consents/${flow.id}/decision`,body)).status,400);
    noCredentialLogs([view.nonce,JSON.stringify(assertion),"PRIVATE_SQL_DETAIL"]);
  } finally {
    await db.client.query(`DROP TRIGGER _fail_consent_save ON bot_connections; DROP FUNCTION public._fail_consent_save()`);
  }
});
