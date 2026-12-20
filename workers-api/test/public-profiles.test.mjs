import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { PublicProfileNotFoundError, queryPublicProfile } from "../src/public-profiles.ts";

test("public Profile returns public fields, counts, and published Post cards only", async () => {
  const calls = [];
  const client = { async query(text, values) {
    calls.push({ text, values });
    if (calls.length === 1) return { rows: [{
      id: "7", display_name: "Writer", username: "writer", public_id: "rn_public123",
      bio: "Bio", avatar_url: "", social_links: { x: "https://x.com/writer" },
      following_count: 2, followers_count: "3",
    }] };
    return { rows: [{
      id: "9", title: "公開済み", excerpt: "あ".repeat(220), slug: "public-post",
      post_format: "article", slide_url: null, tags: ["公開"], published_at: new Date("2026-09-19T00:00:00Z"),
    }] };
  } };

  const payload = await queryPublicProfile(client, "WRITER");

  assert.deepEqual(calls[0].values, ["writer"]);
  assert.match(calls[1].text, /publication_status = 'published'/);
  assert.deepEqual(calls[1].values, ["7"]);
  assert.deepEqual(payload.profile.social_links, { x: "https://x.com/writer", github: "", website: "" });
  assert.equal(payload.profile.followers_count, 3);
  assert.equal(payload.posts[0].excerpt, `${"あ".repeat(157)}...`);
});

test("public Profile hides unknown usernames behind a not-found error without querying Posts", async () => {
  let calls = 0;
  const client = { async query() { calls += 1; return { rows: [] }; } };
  await assert.rejects(queryPublicProfile(client, "missing"), PublicProfileNotFoundError);
  assert.equal(calls, 1);
});

test("Hyperdrive anonymous reader rethrows missing public Profiles instead of mapping them to 503", async () => {
  const source = await readFile(new URL("../src/projects.ts", import.meta.url), "utf8");
  const start = source.indexOf("export async function withAnonymousProjectReader");
  const rest = source.slice(start);
  const next = rest.indexOf("\nexport async function", 1);
  const slice = next === -1 ? rest : rest.slice(0, next);
  assert.match(slice, /PublicProfileNotFoundError/);
});
