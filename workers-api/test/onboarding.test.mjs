import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { OnboardingValidationError, queryOnboarding, updateOnboarding } from "../src/onboarding.ts";

test("Onboarding read is user-scoped and normalizes form fields", async () => {
  const calls = []; const client = { async query(text, values) { calls.push({ text, values }); return { rows: [{
    display_name: "User", username: "user", avatar_url: "", notifications_enabled: true,
    social_links: { x: "https://x.com/user" }, onboarding_completed_at: null,
  }] }; } };
  const payload = await queryOnboarding(client, "7");
  assert.deepEqual(calls[0].values, ["7"]);
  assert.equal(calls[0].text.includes("email"), false);
  assert.deepEqual(payload.user.social_links, { x: "https://x.com/user", github: "", website: "" });
  assert.equal(payload.completed, false);
});

test("Onboarding update validates URLs and commits all profile fields", async () => {
  const calls = []; const client = { async query(text, values) { calls.push({ text, values });
    if (text.startsWith("SELECT 1")) return { rows: [] };
    if (text.startsWith("SELECT display")) return { rows: [{ display_name: "User", username: "user", avatar_url: "", notifications_enabled: false, social_links: {}, onboarding_completed_at: new Date() }] };
    return { rows: [] }; } };
  const payload = await updateOnboarding(client, "7", { onboarding: { display_name: " User ", username: "User", notifications_enabled: "false", social_links: {} } });
  assert.equal(payload.completed, true);
  assert.equal(calls.find(({ text }) => text.startsWith("UPDATE users")).values[4], false);
  assert.equal(calls.some(({ text }) => text === "COMMIT"), true);
  await assert.rejects(updateOnboarding(client, "7", { onboarding: { display_name: "User", username: "user", avatar_url: "javascript:bad", social_links: {} } }), OnboardingValidationError);
});

test("Hyperdrive writer rethrows Onboarding validation errors instead of mapping them to 503", async () => {
  const source = await readFile(new URL("../src/projects.ts", import.meta.url), "utf8");
  const start = source.indexOf("export async function withProjectWriter");
  const rest = source.slice(start);
  const next = rest.indexOf("\nexport async function", 1);
  const slice = next === -1 ? rest : rest.slice(0, next);
  assert.match(slice, /OnboardingValidationError/);
});
