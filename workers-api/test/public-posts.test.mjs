import assert from "node:assert/strict";
import test from "node:test";
import { PublicPostNotFoundError, queryPublicPost, queryPublicPosts } from "../src/public-posts.ts";

function clientWith(rows) {
  const calls = [];
  return { calls, async query(text, values) { calls.push({ text, values }); return { rows }; } };
}

test("public Post show returns only the published body and public author fields", async () => {
  const client = clientWith([{
    id: 9, title: "公開する判断", excerpt: "本文", post_format: "article", slide_url: null, slug: "decision",
    tags: ["renote"], published_at: new Date("2026-09-18T10:00:00Z"), display_name: "Writer",
    username: "writer", public_id: "rn_abcdefghij", email: "hidden@example.com",
  }]);
  const payload = await queryPublicPost(client, "decision");
  assert.equal(payload.post.id, "9");
  assert.equal(payload.post.body, "本文");
  assert.equal(payload.post.author.initials, "WR");
  assert.equal(JSON.stringify(payload).includes("hidden@example.com"), false);
  assert.match(client.calls[0].text, /publication_status = 'published'/);
  assert.deepEqual(client.calls[0].values, ["decision"]);
});
test("public Post show hides drafts and unknown slugs behind the same not-found error", async () => {
  await assert.rejects(queryPublicPost(clientWith([]), "private-draft"), PublicPostNotFoundError);
});

test("public Post timeline filters, orders, paginates, and returns compact cards", async () => {
  const calls = [];
  const client = { calls, async query(text, values) {
    calls.push({ text, values });
    return calls.length === 1 ? { rows: [{ total: "2" }] } : { rows: [{
      id: "9", title: "出荷", excerpt: "あ".repeat(220), post_format: "article", slide_url: null,
      slug: "ship", tags: ["出荷"], published_at: new Date("2026-09-18T10:00:00Z"),
      display_name: "Writer", username: "writer", public_id: "rn_abcdefghij",
    }] };
  } };
  const payload = await queryPublicPosts(client, { page: 2, perPage: 1, postFormat: "article", q: "#出荷" });
  assert.equal(payload.posts[0].excerpt, `${"あ".repeat(157)}...`);
  assert.deepEqual(payload.meta, { page: 2, per_page: 1, total: 2, has_more: false });
  assert.match(calls[0].text, /publication_status = 'published'/);
  assert.match(calls[0].text, /LOWER\(d\.title\) LIKE/);
  assert.match(calls[1].text, /ORDER BY d\.published_at DESC, d\.id DESC/);
  assert.deepEqual(calls[1].values.slice(-2), [1, 1]);
});

test("public Post timeline ignores unknown formats and escapes SQL wildcard search", async () => {
  const calls = [];
  const client = { calls, async query(text, values) { calls.push({ text, values }); return { rows: calls.length === 1 ? [{ total: 0 }] : [] }; } };
  await queryPublicPosts(client, { page: 1, perPage: 24, postFormat: "video", q: "100%_done" });
  assert.equal(calls[0].text.includes("post_format ="), false);
  assert.equal(calls[0].values[0], "%100\\%\\_done%");
});

test("following Post timeline filters authors by the verified Supabase subject", async () => {
  const calls = [];
  const client = { async query(text, values) { calls.push({ text, values }); return { rows: calls.length === 1 ? [{ total: 0 }] : [] }; } };
  await queryPublicPosts(client, {
    page: 1, perPage: 24, followingSubject: "2f1cc6e1-8f0b-4db9-929f-511e157fe821",
  });
  assert.match(calls[0].text, /FROM follows f JOIN users viewer/);
  assert.match(calls[0].text, /viewer\.supabase_id/);
  assert.equal(calls[0].values[0], "2f1cc6e1-8f0b-4db9-929f-511e157fe821");
});
