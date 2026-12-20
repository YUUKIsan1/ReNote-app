import assert from "node:assert/strict";
import test from "node:test";
import { BotPasskeyManagement } from "../src/bot-passkey-management.ts";
import {
  authenticator,
  storage,
} from "./helpers/bot-passkey-authenticator.mjs";
const subject = crypto.randomUUID(),
  config = { rpID: "passkey.example", origin: "https://passkey.example" };
const session = (sessionId = crypto.randomUUID(), timestamp = 2) => ({
  kind: "browser",
  subject,
  role: "authenticated",
  claims: {},
  authentication: {
    sessionId,
    methods: [{ method: "password", timestamp }],
    aal: "aal1",
  },
});
// Google-only account: OAuth first factor, then Supabase MFA TOTP verify on the same session.
const googleSession = (sessionId, { aal = "aal2", totp = 2, oauth = 0 } = {}) => ({
  kind: "browser",
  subject,
  role: "authenticated",
  claims: {},
  authentication: {
    sessionId,
    methods: [
      { method: "oauth", timestamp: oauth },
      ...(totp === null ? [] : [{ method: "totp", timestamp: totp }]),
    ],
    aal,
  },
});
function fixture({ allowPasswordBootstrap = false } = {}) {
  const saved = storage();
  let now = 1000;
  const state = { bootstrapped: false, keys: [], total: 0 };
  const calls = [];
  const deps = {
    now: () => now,
    config,
    allowPasswordBootstrap,
    snapshot: async () => structuredClone(state),
    insert: async (subject, key, proof) => {
      calls.push({ key, proof });
      state.keys.push(key);
      state.total++;
      state.bootstrapped = true;
    },
    remove: async (subject, id, proof) => {
      calls.push({ id, proof });
      state.keys = state.keys.filter((k) => k.id !== id);
    },
  };
  return {
    saved,
    state,
    calls,
    deps,
    manager: new BotPasskeyManagement(saved, deps),
    advance: (ms) => (now += ms),
  };
}
test("initial enrollment (併用 mode): begin, fresh password, UV registration; no flow reuse and no zero-key bootstrap reset", async () => {
  const f = fixture({ allowPasswordBootstrap: true }),
    original = session(),
    a = authenticator();
  const start = await f.manager.handle("registration/start", original, {});
  assert.equal(start.authorization, "totp");
  assert.equal(start.password_fallback, true);
  await assert.rejects(
    f.manager.handle("registration/authorize", original, {
      flowId: start.flowId,
    }),
  );
  assert.equal(f.calls.length, 0);
  const fresh = await f.manager.handle("registration/start", original, {});
  f.advance(1001);
  const reauthenticated = session();
  const options = await f.manager.handle(
    "registration/authorize",
    reauthenticated,
    { flowId: fresh.flowId },
  );
  await f.manager.handle("registration/finish", reauthenticated, {
    flowId: fresh.flowId,
    response: a.registration(options.options),
  });
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].proof, null);
  await assert.rejects(
    f.manager.handle("registration/finish", reauthenticated, {
      flowId: fresh.flowId,
      response: a.registration(options.options),
    }),
  );
  f.state.keys = [];
  await assert.rejects(f.manager.handle("registration/start", session(), {}));
});
test("add/remove require distinct fresh existing-key proof and bound owner/target; failed/cancelled proof creates nothing", async () => {
  const f = fixture(),
    a = authenticator();
  Object.assign(f.state, { bootstrapped: true, keys: [a.record], total: 1 });
  const start = await f.manager.handle("registration/start", session(), {});
  assert.equal(start.authorization, "passkey");
  await assert.rejects(
    f.manager.handle(
      "registration/authorize",
      { ...session(), subject: crypto.randomUUID() },
      { flowId: start.flowId, response: a.assertion(start.options) },
    ),
  );
  const again = await f.manager.handle("registration/start", session(), {});
  const actor = session();
  const options = await f.manager.handle("registration/authorize", actor, {
    flowId: again.flowId,
    response: a.assertion(again.options),
  });
  const b = authenticator();
  await f.manager.handle("registration/finish", actor, {
    flowId: again.flowId,
    response: b.registration(options.options),
  });
  assert.equal(f.calls[0].proof.credentialId, a.record.credentialId);
  const remove = await f.manager.handle("removal/start", session(), {
    keyId: a.record.id,
  });
  await assert.rejects(
    f.manager.handle("registration/authorize", session(), {
      flowId: remove.flowId,
      response: a.assertion(remove.options),
    }),
  );
  const retry = await f.manager.handle("removal/start", session(), {
    keyId: a.record.id,
  });
  await f.manager.handle("removal/finish", session(), {
    flowId: retry.flowId,
    response: a.assertion(retry.options),
  });
  assert.equal(f.calls[1].id, a.record.id);
});

test("Google-only account bootstraps the first passkey with a fresh TOTP aal2 on the same session; aal1 is rejected", async () => {
  const f = fixture(),
    a = authenticator(),
    sid = crypto.randomUUID();
  const start = await f.manager.handle("registration/start", googleSession(sid, { aal: "aal1", totp: null }), {});
  assert.equal(start.authorization, "totp");
  assert.equal(start.password_fallback, false);
  f.advance(1001);
  // aal1 (no TOTP verify yet) cannot authorize, and the flow is spent.
  await assert.rejects(
    f.manager.handle("registration/authorize", googleSession(sid, { aal: "aal1", totp: null }), { flowId: start.flowId }),
  );
  await assert.rejects(
    f.manager.handle("registration/authorize", googleSession(sid), { flowId: start.flowId }),
  );
  // A new flow, then TOTP verify (aal2, amr totp newer than start) on the same session.
  const again = await f.manager.handle("registration/start", googleSession(sid, { aal: "aal1", totp: null }), {});
  f.advance(1000);
  const options = await f.manager.handle(
    "registration/authorize",
    googleSession(sid, { totp: 3 }),
    { flowId: again.flowId },
  );
  await assert.rejects(
    f.manager.handle("registration/finish", googleSession(crypto.randomUUID(), { totp: 3 }), {
      flowId: again.flowId,
      response: a.registration(options.options),
    }),
  );
  assert.equal(f.calls.length, 0);
  const third = await f.manager.handle("registration/start", googleSession(sid, { totp: 3 }), {});
  f.advance(1000);
  const ok = await f.manager.handle("registration/authorize", googleSession(sid, { totp: 4 }), { flowId: third.flowId });
  await f.manager.handle("registration/finish", googleSession(sid, { totp: 4 }), {
    flowId: third.flowId,
    response: a.registration(ok.options),
  });
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].proof, null);
});

test("default (置き換え) mode rejects password-only re-auth and stale aal2 for the first passkey", async () => {
  const f = fixture(),
    sid = crypto.randomUUID();
  const start = await f.manager.handle("registration/start", session(undefined, 1), {});
  f.advance(1001);
  await assert.rejects(
    f.manager.handle("registration/authorize", session(undefined, 2), { flowId: start.flowId }),
  );
  // aal2 from a TOTP verify made before this flow started cannot be reused.
  const stale = await f.manager.handle("registration/start", googleSession(sid, { totp: 1 }), {});
  f.advance(1000);
  await assert.rejects(
    f.manager.handle("registration/authorize", googleSession(sid, { totp: 2 }), { flowId: stale.flowId }),
  );
  assert.equal(f.calls.length, 0);
});

const code = (expected) => (error) => {
  assert.equal(error.code, expected);
  return true;
};
test("first passkey requires a first-factor sign-in within 10 minutes: stale aal2 TOTP is rejected, a fresh Google re-login passes", async () => {
  const f = fixture(),
    a = authenticator(),
    stolen = crypto.randomUUID();
  // oauth at t=0; 10m01s later a refreshed (e.g. stolen) session cannot even start.
  f.advance(600_000);
  await assert.rejects(
    f.manager.handle("registration/start", googleSession(stolen, { aal: "aal1", totp: null }), {}),
    code("recent_login_required"),
  );
  // Started while the sign-in was 9 minutes old, TOTP verified 2 minutes later: rejected at authorize.
  const g = fixture(),
    sid = crypto.randomUUID();
  g.advance(540_000 - 1000);
  const start = await g.manager.handle("registration/start", googleSession(sid, { aal: "aal1", totp: null }), {});
  g.advance(120_000);
  await assert.rejects(
    g.manager.handle("registration/authorize", googleSession(sid, { totp: 660 }), { flowId: start.flowId }),
    code("recent_login_required"),
  );
  assert.equal(g.calls.length, 0);
  // Signing in with Google again (new session, fresh oauth amr) makes the same TOTP path pass.
  const relogin = crypto.randomUUID();
  const again = await g.manager.handle(
    "registration/start",
    googleSession(relogin, { aal: "aal1", totp: null, oauth: 660 }),
    {},
  );
  assert.equal(again.recent_login_required, false);
  g.advance(1000);
  const ok = await g.manager.handle(
    "registration/authorize",
    googleSession(relogin, { totp: 661, oauth: 660 }),
    { flowId: again.flowId },
  );
  await g.manager.handle("registration/finish", googleSession(relogin, { totp: 661, oauth: 660 }), {
    flowId: again.flowId,
    response: a.registration(ok.options),
  });
  assert.equal(g.calls.length, 1);
  void f;
});
test("an expired first-passkey flow reports passkey_flow_expired once, then is spent", async () => {
  const f = fixture(),
    sid = crypto.randomUUID();
  const start = await f.manager.handle("registration/start", googleSession(sid, { aal: "aal1", totp: null }), {});
  f.advance(300_000);
  await assert.rejects(
    f.manager.handle("registration/authorize", googleSession(sid, { totp: 300 }), { flowId: start.flowId }),
    code("passkey_flow_expired"),
  );
  await assert.rejects(
    f.manager.handle("registration/authorize", googleSession(sid, { totp: 300 }), { flowId: start.flowId }),
    code("passkey_required"),
  );
});
test("併用 mode: a stale sign-in can still start (password re-auth is itself a fresh sign-in) and is flagged", async () => {
  const f = fixture({ allowPasswordBootstrap: true }),
    sid = crypto.randomUUID();
  f.advance(700_000);
  const start = await f.manager.handle("registration/start", googleSession(sid, { aal: "aal1", totp: null }), {});
  assert.equal(start.recent_login_required, true);
  assert.equal(start.password_fallback, true);
  f.advance(1000);
  await assert.rejects(
    f.manager.handle("registration/authorize", googleSession(sid, { totp: 702 }), { flowId: start.flowId }),
    code("recent_login_required"),
  );
});
