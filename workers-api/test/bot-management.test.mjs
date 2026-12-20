import assert from "node:assert/strict";
import test from "node:test";
import { SignJWT } from "jose";
import { Pool } from "pg";
import worker from "../src/index.ts";
const subject = crypto.randomUUID(),
  secret = crypto.randomUUID() + crypto.randomUUID(),
  id = crypto.randomUUID();
const paths = [
  ["GET", "/api/v1/bot/connections"],
  ["POST", `/api/v1/bot/consents/${id}/prepare`],
  ["POST", `/api/v1/bot/consents/${id}/decision`],
  ["POST", `/api/v1/bot/connections/${id}/revoke`],
];
const env = {
  SUPABASE_URL: "https://fixture.supabase.co",
  SUPABASE_JWT_SECRET: secret,
  FRONTEND_URLS: "https://app.example",
  MCP_ENABLED: "true",
  BOT_OAUTH_ENABLED: "true",
  OAUTH_KV: {},
  BOT_OAUTH_RATE: { limit: async () => ({ success: true }) },
  HYPERDRIVE_WRITER: { connectionString: "postgres://fixture" },
};
async function jwt(extra = {}) {
  return new SignJWT({ role: "authenticated", ...extra })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(subject)
    .setIssuer(env.SUPABASE_URL + "/auth/v1")
    .setAudience("authenticated")
    .setExpirationTime("5m")
    .sign(new TextEncoder().encode(secret));
}
test("Bot management requires browser authentication for every operation", async () => {
  for (const [method, path] of paths) {
    for (const headers of [
      {},
      { cookie: "fake=session" },
      { authorization: "Bearer opaque" },
      { authorization: `Bearer ${await jwt({ client_id: "delegated" })}` },
    ]) {
      const response = await worker.fetch(
        new Request("https://api.example" + path, { method, headers }),
        env,
      );
      assert.equal(response.status, 401, path);
      assert.equal(response.headers.get("cache-control"), "no-store");
    }
  }
});
test("Bot management rejects Origin and oversized inputs before SQL and forwards only verified identity", async (t) => {
  const original = Pool.prototype.connect;
  const calls = [];
  let sql = 0;
  Pool.prototype.connect = async () => ({
    query: async (q) => {
      sql++;
      return {
        rows: String(q).includes("SELECT u.id") ? [{ id: "37" }] : [],
        rowCount: 0,
      };
    },
    release() {},
  });
  t.after(() => (Pool.prototype.connect = original));
  const runtime = {
    ...env,
    BOT_OAUTH_STATE: {
      idFromName: (name) => name,
      get: (name) => ({
        fetch: async (request) => {
          calls.push({ name, input: await request.json() });
          return Response.json(
            { ok: true },
            { headers: { "cache-control": "no-store" } },
          );
        },
      }),
    },
  };
  const authorization = `Bearer ${await jwt()}`;
  for (const origin of [undefined, "null", "https://evil.example"]) {
    const response = await worker.fetch(
      new Request(`https://api.example/api/v1/bot/consents/${id}/prepare`, {
        method: "POST",
        headers: {
          authorization,
          "content-type": "application/json",
          ...(origin ? { origin } : {}),
        },
        body: "{}",
      }),
      runtime,
    );
    assert.equal(response.status, 403);
    assert.equal(response.headers.get("referrer-policy"), "no-referrer");
  }
  assert.equal(sql, 0);
  const large = await worker.fetch(
    new Request(`https://api.example/api/v1/bot/consents/${id}/prepare`, {
      method: "POST",
      headers: {
        authorization,
        origin: "https://app.example",
        "content-type": "application/json",
      },
      body: " ".repeat(4097),
    }),
    runtime,
  );
  assert.equal(large.status, 413);
  assert.equal(sql, 0);
  for (const [method, path] of paths.slice(1)) {
    const body = path.endsWith("/decision")
      ? { nonce: "nonce", decision: "approve", scopes: ["tasks:read"] }
      : {};
    const response = await worker.fetch(
      new Request("https://api.example" + path, {
        method,
        headers: {
          authorization,
          origin: "https://app.example",
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
      }),
      runtime,
    );
    assert.equal(response.status, 200);
    assert.deepEqual(calls.at(-1).input.actor, { subject, userId: "37" });
    assert.equal(calls.at(-1).name, `consent:${id}`);
  }
});

test("MCP global shutdown blocks new browser consent but preserves connection list/revoke and manual health", async (t) => {
  const original = Pool.prototype.connect;
  Pool.prototype.connect = async () => ({
    query: async (q) => ({
      rows: String(q).includes("SELECT u.id") ? [{ id: "37" }] : [],
      rowCount: 0,
    }),
    release() {},
  });
  t.after(() => {
    Pool.prototype.connect = original;
  });
  const calls = [];
  const runtime = {
    ...env,
    MCP_ENABLED: "false",
    BOT_OAUTH_STATE: {
      idFromName: (name) => name,
      get: () => ({
        fetch: async (request) => {
          calls.push(new URL(request.url).pathname);
          return Response.json({ revoked: true });
        },
      }),
    },
  };
  const authorization = `Bearer ${await jwt()}`;
  for (const [method, path] of paths) {
    const response = await worker.fetch(
      new Request("https://api.example" + path, {
        method,
        headers: {
          authorization,
          origin: "https://app.example",
          "content-type": "application/json",
        },
        ...(method === "POST" ? { body: "{}" } : {}),
      }),
      runtime,
    );
    assert.equal(
      response.status,
      path.includes("/consents/") ? 503 : 200,
      path,
    );
  }
  assert.deepEqual(calls, ["/revoke"]);
  for (const path of ["/up", "/api/v1/health"])
    assert.equal(
      (await worker.fetch(new Request("https://api.example" + path), runtime))
        .status,
      200,
    );
  assert.equal(
    (
      await worker.fetch(
        new Request("https://api.example/api/v1/tasks"),
        runtime,
      )
    ).status,
    401,
  );
});

test("passkey routes require browser tokens and exact Origin; paused preserves management, no secret claims forwarded", async () => {
  const calls = [];
  const runtime = {
    ...env,
    MCP_ENABLED: "false",
    BOT_CONSENT_FRONTEND_ORIGIN: "https://app.example",
    BOT_OAUTH_STATE: {
      idFromName: (name) => name,
      get: (name) => ({
        fetch: async (request) => {
          calls.push({ name, input: await request.json() });
          return Response.json({ ok: true });
        },
      }),
    },
  };
  for (const path of [
    "passkeys",
    "passkeys/registration/start",
    "passkeys/registration/authorize",
    "passkeys/registration/finish",
    "passkeys/removal/start",
    "passkeys/removal/finish",
    `consents/${id}/passkey`,
  ]) {
    const method = path === "passkeys" ? "GET" : "POST";
    assert.equal(
      (
        await worker.fetch(
          new Request(`https://api.example/api/v1/bot/${path}`, { method }),
          runtime,
        )
      ).status,
      401,
    );
  }
  const authorization = `Bearer ${await jwt({ session_id: crypto.randomUUID(), amr: [{ method: "password", timestamp: 1 }], email: "never-forward@example.invalid" })}`;
  const response = await worker.fetch(
    new Request("https://api.example/api/v1/bot/passkeys/registration/start", {
      method: "POST",
      headers: {
        authorization,
        origin: "https://app.example",
        "content-type": "application/json",
      },
      body: "{}",
    }),
    runtime,
  );
  assert.equal(response.status, 200);
  assert.equal(calls[0].name, `passkeys:${subject}`);
  assert.deepEqual(calls[0].input.session.claims, {});
  assert.doesNotMatch(JSON.stringify(calls), /never-forward/);
  for (const origin of ["https://other.example", "null"]) {
    assert.equal(
      (
        await worker.fetch(
          new Request(
            "https://api.example/api/v1/bot/passkeys/registration/start",
            {
              method: "POST",
              headers: {
                authorization,
                origin,
                "content-type": "application/json",
              },
              body: "{}",
            },
          ),
          runtime,
        )
      ).status,
      403,
    );
  }
  assert.equal(calls.length, 1);
});

test("decision account-check failure returns only a finite diagnostic and never reaches the DO", async t => {
  const original = Pool.prototype.connect, info = console.info, logs = [];
  Pool.prototype.connect = async () => { throw Object.assign(new Error("PRIVATE_DATABASE_DETAIL"), {code:"42501"}); };
  console.info = (...args) => logs.push(args);
  t.after(() => {Pool.prototype.connect=original;console.info=info;});
  let forwarded=0;
  const response=await worker.fetch(new Request(`https://api.example/api/v1/bot/consents/${id}/decision`, {
    method:"POST",headers:{authorization:`Bearer ${await jwt()}`,origin:"https://app.example","content-type":"application/json"},
    body:JSON.stringify({nonce:"PRIVATE_NONCE",decision:"approve",scopes:["tasks:read"]}),
  }), {...env,BOT_OAUTH_STATE:{idFromName:n=>n,get:()=>({fetch:()=>{forwarded++;throw new Error("Unexpected forward");}})}});
  assert.equal(response.status,503);
  assert.equal(response.headers.get("cache-control"),"no-store");
  const body=await response.json();
  assert.equal(body.error.code,"temporarily_unavailable");
  assert.deepEqual(body.error.details,{stage:"account_check",reason:"db_permissions"});
  assert.equal(forwarded,0);
  assert.doesNotMatch(JSON.stringify({body,logs}),/PRIVATE_|42501/);
  assert.ok(logs.some(([line])=>JSON.parse(line).event==="bot.oauth.consent_failure"));
});
