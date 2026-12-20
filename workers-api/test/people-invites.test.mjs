import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { PeopleInviteNotFoundError, queryPeopleInvite } from "../src/people-invites.ts";

test("People invite preview normalizes the public id and returns public fields only", async () => {
  const calls = [];
  const client = { async query(text, values) {
    calls.push({ text, values });
    return { rows: [{ public_id: "rn_aiko000001", username: "aiko_tanaka", display_name: "Aiko Tanaka" }] };
  } };

  const payload = await queryPeopleInvite(client, " RN_AIKO000001 ");

  assert.deepEqual(calls[0].values, ["rn_aiko000001"]);
  assert.equal(calls[0].text.includes("email"), false);
  assert.deepEqual(payload, { invite: {
    public_id: "rn_aiko000001", username: "aiko_tanaka", display_name: "Aiko Tanaka", initials: "AI",
  } });
});

test("People invite preview maps unknown public ids to a domain not-found error", async () => {
  const client = { async query() { return { rows: [] }; } };
  await assert.rejects(queryPeopleInvite(client, "rn_missing001"), PeopleInviteNotFoundError);
});

test("Hyperdrive anonymous reader rethrows missing People invites instead of mapping them to 503", async () => {
  const source = await readFile(new URL("../src/projects.ts", import.meta.url), "utf8");
  const start = source.indexOf("export async function withAnonymousProjectReader");
  const rest = source.slice(start);
  const next = rest.indexOf("\nexport async function", 1);
  const slice = next === -1 ? rest : rest.slice(0, next);
  assert.match(slice, /PeopleInviteNotFoundError/);
});
