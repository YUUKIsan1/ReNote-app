import assert from "node:assert/strict";
import test from "node:test";
import { SignJWT } from "jose";
import { authenticate } from "../src/auth.ts";
import {
  hasRecentPrimaryAuth,
  requireFreshBootstrapProof,
  requireFreshPassword,
  requireFreshTotp,
} from "../src/bot-passkey-auth.ts";
const subject = crypto.randomUUID(),
  oldSession = crypto.randomUUID();
const env = {
  SUPABASE_URL: "https://auth.example",
  SUPABASE_JWT_SECRET: "local-test-key-with-enough-entropy",
};
const startedAt = Date.now() - 10000;
const now = Date.now();
async function session(claims) {
  const token = await new SignJWT({ role: "authenticated", ...claims })
    .setSubject(subject)
    .setProtectedHeader({ alg: "HS256" })
    .setIssuer(env.SUPABASE_URL + "/auth/v1")
    .setAudience("authenticated")
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(new TextEncoder().encode(env.SUPABASE_JWT_SECRET));
  return authenticate(
    new Request("https://worker.example", {
      headers: { authorization: `Bearer ${token}` },
    }),
    env,
  );
}
const flow = { subject, sessionId: oldSession, startedAt };
test("initial key enrollment requires newly password-authenticated same subject and new session", async () => {
  const signed = await session({
    session_id: crypto.randomUUID(),
    amr: [{ method: "password", timestamp: Math.floor(now / 1000) }],
  });
  requireFreshPassword(signed, flow, now);
  assert.throws(() =>
    requireFreshPassword(
      { ...signed, subject: crypto.randomUUID() },
      flow,
      now,
    ),
  );
});
test("fresh iat, refresh, unsigned metadata, missing/malformed claims and same-second password cannot bootstrap", async () => {
  for (const claims of [
    {},
    {
      session_id: crypto.randomUUID(),
      amr: [
        { method: "password", timestamp: Math.floor(startedAt / 1000) - 1 },
      ],
    },
    {
      session_id: crypto.randomUUID(),
      amr: [{ method: "token_refresh", timestamp: Math.floor(now / 1000) }],
    },
    {
      session_id: oldSession,
      amr: [{ method: "password", timestamp: Math.floor(now / 1000) }],
    },
    {
      session_id: crypto.randomUUID(),
      amr: [{ method: "password", timestamp: String(Math.floor(now / 1000)) }],
    },
    {
      session_id: crypto.randomUUID(),
      user_metadata: {
        amr: [{ method: "password", timestamp: Math.floor(now / 1000) }],
      },
    },
    {
      session_id: crypto.randomUUID(),
      amr: [{ method: "password", timestamp: Math.floor(startedAt / 1000) }],
    },
    {
      session_id: crypto.randomUUID(),
      amr: [{ method: "password", timestamp: Math.floor(now / 1000) + 60 }],
    },
  ]) {
    const signed = await session(claims);
    assert.throws(() => requireFreshPassword(signed, flow, now));
  }
});

test("aal is read only from the signed JWT claim; anything but aal2 is aal1", async () => {
  const sid = crypto.randomUUID();
  assert.equal((await session({ session_id: sid, aal: "aal2" })).authentication.aal, "aal2");
  assert.equal((await session({ session_id: sid })).authentication.aal, "aal1");
  assert.equal((await session({ session_id: sid, aal: "AAL2" })).authentication.aal, "aal1");
  assert.equal(
    (await session({ session_id: sid, user_metadata: { aal: "aal2" } })).authentication.aal,
    "aal1",
  );
});
test("TOTP bootstrap: Google-only same session at aal2 with a fresh totp amr passes; aal1 or stale/other-session fails", async () => {
  const sid = crypto.randomUUID();
  const totpFlow = { subject, sessionId: sid, startedAt };
  const fresh = [
    { method: "oauth", timestamp: Math.floor(startedAt / 1000) - 300 },
    { method: "totp", timestamp: Math.floor(now / 1000) },
  ];
  const ok = await session({ session_id: sid, aal: "aal2", amr: fresh });
  requireFreshTotp(ok, totpFlow, now);
  requireFreshBootstrapProof(ok, totpFlow, now, { allowPassword: false });
  for (const claims of [
    { session_id: sid, aal: "aal1", amr: fresh },
    { session_id: sid, amr: fresh },
    { session_id: crypto.randomUUID(), aal: "aal2", amr: fresh },
    { session_id: sid, aal: "aal2", amr: [{ method: "totp", timestamp: Math.floor(startedAt / 1000) }] },
    { session_id: sid, aal: "aal2", amr: [{ method: "totp", timestamp: Math.floor(now / 1000) + 60 }] },
    { session_id: sid, aal: "aal2", amr: [{ method: "oauth", timestamp: Math.floor(now / 1000) }] },
    { session_id: sid, aal: "aal2", user_metadata: { amr: fresh } },
  ]) {
    const signed = await session(claims);
    assert.throws(() => requireFreshTotp(signed, totpFlow, now));
    assert.throws(() => requireFreshBootstrapProof(signed, totpFlow, now, { allowPassword: true }));
  }
  assert.throws(() => requireFreshTotp({ ...ok, subject: crypto.randomUUID() }, totpFlow, now));
  assert.throws(() => requireFreshTotp(ok, totpFlow, startedAt + 300000));
});
test("password re-auth is accepted only when 併用 is enabled", async () => {
  const signed = await session({
    session_id: crypto.randomUUID(),
    amr: [{ method: "password", timestamp: Math.floor(now / 1000) }],
  });
  assert.throws(() => requireFreshBootstrapProof(signed, flow, now, { allowPassword: false }));
  requireFreshBootstrapProof(signed, flow, now, { allowPassword: true });
});
test("bootstrap needs an oauth/password sign-in within 10 minutes; totp, otp, future or unsigned entries do not count", async () => {
  const sid = crypto.randomUUID();
  const totpFlow = { subject, sessionId: sid, startedAt };
  const nowS = Math.floor(now / 1000);
  const totp = { method: "totp", timestamp: nowS };
  const withPrimary = (primary) =>
    session({ session_id: sid, aal: "aal2", amr: [primary, totp].filter(Boolean) });
  for (const method of ["oauth", "password"]) {
    const fresh = await withPrimary({ method, timestamp: nowS - 599 });
    assert.equal(hasRecentPrimaryAuth(fresh, now), true);
    requireFreshBootstrapProof(fresh, totpFlow, now, { allowPassword: false });
  }
  for (const primary of [
    { method: "oauth", timestamp: nowS - 601 },
    { method: "password", timestamp: nowS - 3600 },
    { method: "otp", timestamp: nowS },
    { method: "oauth", timestamp: nowS + 60 },
    null,
  ]) {
    const stale = await withPrimary(primary);
    assert.equal(hasRecentPrimaryAuth(stale, now), false);
    // TOTP itself is valid, so the failure is specifically the stale sign-in.
    requireFreshTotp(stale, totpFlow, now);
    assert.throws(
      () => requireFreshBootstrapProof(stale, totpFlow, now, { allowPassword: false }),
      (e) => e.code === "recent_login_required",
    );
  }
  const unsigned = await session({
    session_id: sid,
    aal: "aal2",
    amr: [totp],
    user_metadata: { amr: [{ method: "oauth", timestamp: nowS }] },
  });
  assert.equal(hasRecentPrimaryAuth(unsigned, now), false);
});
