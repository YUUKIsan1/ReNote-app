import assert from "node:assert/strict";
import test from "node:test";
import { queryPeopleSearch } from "../src/people-search.ts";

test("People search excludes the viewer, escapes prefix wildcards, orders, and limits", async () => {
  const calls = [];
  const client = { async query(text, values) {
    calls.push({ text, values });
    return { rows: [{ id: "2", username: "peer_one", public_id: "rn_peer000001", display_name: "Peer" }] };
  } };
  const payload = await queryPeopleSearch(client, "1", " @Peer_% ");
  assert.deepEqual(calls[0].values, ["1", "peer\\_\\%%"]);
  assert.match(calls[0].text, /id <> \$1::bigint/);
  assert.match(calls[0].text, /ORDER BY LOWER\(username\) ASC LIMIT 20/);
  assert.deepEqual(payload.results[0], {
    id: "2", username: "peer_one", public_id: "rn_peer000001", display_name: "Peer", initials: "PE",
  });
});

test("People search adds exact public-id matching only for a valid public id", async () => {
  const calls = [];
  const client = { async query(text, values) { calls.push({ text, values }); return { rows: [] }; } };
  await queryPeopleSearch(client, "1", "RN_ABC1234567");
  assert.match(calls[0].text, /OR public_id = \$3/);
  assert.deepEqual(calls[0].values, ["1", "rn\\_abc1234567%", "rn_abc1234567"]);
});

test("People search rejects short and email-shaped queries without querying users", async () => {
  let calls = 0;
  const client = { async query() { calls += 1; return { rows: [] }; } };
  assert.deepEqual(await queryPeopleSearch(client, "1", "a"), { results: [] });
  assert.deepEqual(await queryPeopleSearch(client, "1", "a@example.com"), { results: [] });
  assert.deepEqual(await queryPeopleSearch(client, "1", "@ "), { results: [] });
  assert.equal(calls, 0);
});
