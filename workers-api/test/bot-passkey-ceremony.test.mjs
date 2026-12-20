import assert from "node:assert/strict";
import test from "node:test";
import {
  beginAssertion,
  verifyAssertion,
  registrationOptions,
  verifyRegistration,
} from "../src/bot-passkey-ceremony.ts";
import {
  authenticator,
  storage,
} from "./helpers/bot-passkey-authenticator.mjs";
const config = { rpID: "passkey.example", origin: "https://passkey.example" };
const binding = {
  subject: crypto.randomUUID(),
  purpose: "consent",
  request: crypto.randomUUID(),
  client: "client",
  scopes: ["tasks:read"],
};
const snapshot = (a) => ({ bootstrapped: true, keys: [a.record], total: 1 });
test("durable assertion binds context, allowed key and expiry; consume survives controller replacement", async () => {
  const a = authenticator(),
    s = storage();
  const options = await beginAssertion(s, binding, snapshot(a), config, 1000);
  const result = await verifyAssertion(
    s,
    binding,
    a.assertion(options),
    () => Promise.resolve(snapshot(a)),
    config,
    1001,
  );
  assert.equal(result.credentialId, a.record.credentialId);
  assert.equal(result.newCounter, 0);
  await assert.rejects(
    verifyAssertion(
      s,
      binding,
      a.assertion(options),
      () => Promise.resolve(snapshot(a)),
      config,
      1002,
    ),
  );
});
test("assertion rejects wrong context, key removal, expiry, cross origin, RP, origin, UV, UP and signature; failed proof is spent", async () => {
  const cases = [
    { context: { ...binding, subject: crypto.randomUUID() } },
    { context: { ...binding, request: "other" } },
    { context: { ...binding, client: "other" } },
    { context: { ...binding, scopes: ["resume:read"] } },
    { context: { ...binding, purpose: "remove" } },
    { removed: true },
    { now: 122000 },
    { flags: 1 },
    { flags: 4 },
    { origin: "https://evil.example" },
    { rpID: "evil.example" },
    { crossOrigin: true },
    { corrupt: true },
  ];
  for (const c of cases) {
    const a = authenticator(),
      s = storage(),
      view = await beginAssertion(s, binding, snapshot(a), config, 1000);
    await assert.rejects(
      verifyAssertion(
        s,
        c.context ?? binding,
        a.assertion(view, c),
        () =>
          Promise.resolve(
            c.removed ? { ...snapshot(a), keys: [] } : snapshot(a),
          ),
        config,
        c.now ?? 1001,
      ),
    );
    await assert.rejects(
      verifyAssertion(
        s,
        binding,
        a.assertion(view),
        () => Promise.resolve(snapshot(a)),
        config,
        1002,
      ),
    );
  }
});
test("registration requires UV and exact origin/RP; verifies real attestation public key", async () => {
  const a = authenticator(),
    options = await registrationOptions(binding.subject, [], config);
  const record = await verifyRegistration(
    a.registration(options),
    options.challenge,
    config,
  );
  assert.equal(record.credentialId, a.record.credentialId);
  assert.deepEqual(record.publicKey, a.record.publicKey);
  for (const changes of [
    { flags: 0x41 },
    { flags: 0x44 },
    { origin: "https://evil.example" },
    { rpID: "evil.example" },
    { crossOrigin: true },
  ])
    await assert.rejects(
      verifyRegistration(
        a.registration(options, changes),
        options.challenge,
        config,
      ),
    );
});
