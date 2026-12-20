import assert from "node:assert/strict";
import test from "node:test";
import { createGoogleCalendarOAuthState, verifyGoogleCalendarOAuthState } from "../src/google-calendar-oauth-state.ts";
import { createNotionOAuthState, verifyNotionOAuthState } from "../src/notion-oauth-state.ts";

const SECRET = "test-secret-key-base-with-enough-entropy";
const SUBJECT = "2f1cc6e1-8f0b-4db9-929f-511e157fe821";
const NOW = Date.parse("2026-09-19T00:00:00.000Z");
const NONCE = Uint8Array.from({ length: 16 }, (_, index) => index);

test("round-trips a Notion state only for its initiating subject and lifetime", async () => {
  const state = await createNotionOAuthState(SUBJECT, SECRET, { now: NOW, nonce: NONCE });
  assert.equal(await verifyNotionOAuthState(state, SUBJECT, SECRET, { now: NOW + 600_000 }), true);
  await assert.rejects(verifyNotionOAuthState(state, "another-subject", SECRET, { now: NOW }), /Invalid Notion OAuth state/);
  await assert.rejects(verifyNotionOAuthState(state, SUBJECT, SECRET, { now: NOW + 600_001 }), /Invalid Notion OAuth state/);
});

test("rejects tampering, malformed states, and a wrong secret", async () => {
  const state = await createNotionOAuthState(SUBJECT, SECRET, { now: NOW, nonce: NONCE });
  const tampered = `${state.slice(0, -1)}${state.endsWith("A") ? "B" : "A"}`;
  for (const [candidate, secret] of [[tampered, SECRET], ["not-a-state", SECRET], [state, "wrong-secret"]]) {
    await assert.rejects(verifyNotionOAuthState(candidate, SUBJECT, secret, { now: NOW }), /Invalid Notion OAuth state/);
  }
});

test("provider contexts prevent Google and Notion state substitution", async () => {
  const google = await createGoogleCalendarOAuthState(SUBJECT, SECRET, { now: NOW, nonce: NONCE });
  const notion = await createNotionOAuthState(SUBJECT, SECRET, { now: NOW, nonce: NONCE });
  assert.notEqual(google, notion);
  await assert.rejects(verifyNotionOAuthState(google, SUBJECT, SECRET, { now: NOW }), /Invalid Notion OAuth state/);
  await assert.rejects(verifyGoogleCalendarOAuthState(notion, SUBJECT, SECRET, { now: NOW }), /Invalid Google Calendar OAuth state/);
});
