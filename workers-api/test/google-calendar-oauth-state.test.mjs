import assert from "node:assert/strict";
import test from "node:test";
import { createGoogleCalendarOAuthState, verifyGoogleCalendarOAuthState } from "../src/google-calendar-oauth-state.ts";

const SECRET = "test-secret-key-base-with-enough-entropy";
const SUBJECT = "2f1cc6e1-8f0b-4db9-929f-511e157fe821";
const NOW = Date.parse("2026-09-19T00:00:00.000Z");

test("round-trips a state only for the initiating subject", async () => {
  const state = await createGoogleCalendarOAuthState(SUBJECT, SECRET, { now: NOW });
  assert.equal(await verifyGoogleCalendarOAuthState(state, SUBJECT, SECRET, { now: NOW + 60_000 }), true);
  await assert.rejects(
    verifyGoogleCalendarOAuthState(state, "another-subject", SECRET, { now: NOW + 60_000 }),
    /Invalid Google Calendar OAuth state/,
  );
});

test("expires after ten minutes and rejects states issued in the future", async () => {
  const state = await createGoogleCalendarOAuthState(SUBJECT, SECRET, { now: NOW });
  assert.equal(await verifyGoogleCalendarOAuthState(state, SUBJECT, SECRET, { now: NOW + 600_000 }), true);
  await assert.rejects(
    verifyGoogleCalendarOAuthState(state, SUBJECT, SECRET, { now: NOW + 600_001 }),
    /Invalid Google Calendar OAuth state/,
  );
  await assert.rejects(
    verifyGoogleCalendarOAuthState(state, SUBJECT, SECRET, { now: NOW - 1 }),
    /Invalid Google Calendar OAuth state/,
  );
});

test("rejects tampered, malformed, and wrong-secret states", async () => {
  const state = await createGoogleCalendarOAuthState(SUBJECT, SECRET, { now: NOW });
  const tampered = `${state.slice(0, -1)}${state.endsWith("A") ? "B" : "A"}`;
  for (const [candidate, secret] of [[tampered, SECRET], ["not-a-state", SECRET], [state, "wrong-secret"]]) {
    await assert.rejects(
      verifyGoogleCalendarOAuthState(candidate, SUBJECT, secret, { now: NOW }),
      /Invalid Google Calendar OAuth state/,
    );
  }
});

test("uses a random nonce while allowing deterministic fixed-input verification", async () => {
  const first = await createGoogleCalendarOAuthState(SUBJECT, SECRET, { now: NOW });
  const second = await createGoogleCalendarOAuthState(SUBJECT, SECRET, { now: NOW });
  assert.notEqual(first, second);

  const nonce = Uint8Array.from({ length: 16 }, (_, index) => index);
  const fixed = await createGoogleCalendarOAuthState(SUBJECT, SECRET, { now: NOW, nonce });
  assert.equal(
    fixed,
    "eyJ2IjoxLCJzdWIiOiIyZjFjYzZlMS04ZjBiLTRkYjktOTI5Zi01MTFlMTU3ZmU4MjEiLCJpYXQiOjE3ODk3NzYwMDAwMDAsImV4cCI6MTc4OTc3NjYwMDAwMCwibm9uY2UiOiJBQUVDQXdRRkJnY0lDUW9MREEwT0R3In0.O1aq-FUlUGoCfSymz7W6RKArhsxhdnigp29J1J8eSWk",
  );
  assert.equal(await verifyGoogleCalendarOAuthState(fixed, SUBJECT, SECRET, { now: NOW }), true);
});
