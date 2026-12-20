import assert from "node:assert/strict";
import test from "node:test";
import { deleteUserStorage, isOwnStoragePath, StorageCleanupError, WITHDRAWAL_STORAGE_BUCKETS } from "../src/account-storage.ts";

const ME = "2f1cc6e1-8f0b-4db9-929f-511e157fe821";
const OTHER = "9a8b7c6d-1111-4222-8333-444455556666";
const ENV = { SUPABASE_URL: "https://example.supabase.co", SUPABASE_SECRET_KEY: "sb_secret_test" };

/** Supabase Storage の list / delete を真似る（フォルダは id: null で返す）。 */
function fakeStorage(initial, { failDeletes = 0, extraListEntries = [], missingBuckets = [] } = {}) {
  const buckets = new Map(Object.entries(initial).map(([b, paths]) => [b, new Set(paths)]));
  const calls = [];
  let deleteFailures = failDeletes;
  const fetchImpl = async (url, init) => {
    const body = init.body ? JSON.parse(init.body) : {};
    calls.push({ url, method: init.method, body, headers: init.headers });
    assert.equal(init.headers.authorization, "Bearer sb_secret_test");
    const list = /\/storage\/v1\/object\/list\/([^/]+)$/.exec(url);
    if (list && init.method === "POST") {
      const bucket = decodeURIComponent(list[1]);
      if (missingBuckets.includes(bucket)) return new Response('{"error":"Bucket not found"}', { status: 400 });
      const objects = [...(buckets.get(bucket) ?? [])].filter((p) => p.startsWith(body.prefix)).sort();
      const seen = new Set();
      const entries = [];
      for (const p of objects) {
        const rest = p.slice(body.prefix.length);
        const slash = rest.indexOf("/");
        if (slash >= 0) {
          const folder = rest.slice(0, slash);
          if (!seen.has(folder)) { seen.add(folder); entries.push({ name: folder, id: null }); }
        } else {
          entries.push({ name: rest, id: `id-${p}` });
        }
      }
      if (body.prefix === `${ME}/`) entries.push(...extraListEntries);
      return Response.json(entries.slice(body.offset, body.offset + body.limit));
    }
    const del = /\/storage\/v1\/object\/([^/]+)$/.exec(url);
    if (del && init.method === "DELETE") {
      if (deleteFailures > 0) { deleteFailures -= 1; return new Response("boom", { status: 500 }); }
      const set = buckets.get(decodeURIComponent(del[1]));
      for (const p of body.prefixes) set?.delete(p);
      return Response.json(body.prefixes.map((name) => ({ name })));
    }
    return new Response("unexpected", { status: 418 });
  };
  return { buckets, calls, fetchImpl };
}

test("withdrawal storage: deletes every own object in document-images and avatars; other users' objects stay", async () => {
  const storage = fakeStorage({
    "document-images": [`${ME}/obsidian/${"a".repeat(64)}.webp`, `${ME}/obsidian/${"b".repeat(64)}.png`, `${OTHER}/obsidian/${"a".repeat(64)}.webp`],
    avatars: [`${ME}/x.png`, `${ME}/old/y.jpg`, `${OTHER}/z.png`],
  });
  assert.equal(await deleteUserStorage(ENV, ME, storage.fetchImpl), 4);
  assert.deepEqual([...storage.buckets.get("document-images")], [`${OTHER}/obsidian/${"a".repeat(64)}.webp`]);
  assert.deepEqual([...storage.buckets.get("avatars")], [`${OTHER}/z.png`]);
  for (const call of storage.calls.filter((c) => c.method === "DELETE")) {
    for (const p of call.body.prefixes) assert.ok(p.startsWith(`${ME}/`), p);
  }
  for (const call of storage.calls.filter((c) => c.method === "POST")) assert.ok(call.body.prefix.startsWith(`${ME}/`));
  assert.deepEqual([...WITHDRAWAL_STORAGE_BUCKETS], ["document-images", "avatars"]);
});

test("withdrawal storage: no images and no avatar is a no-op success (no delete calls)", async () => {
  const storage = fakeStorage({ "document-images": [`${OTHER}/obsidian/${"c".repeat(64)}.png`], avatars: [] });
  assert.equal(await deleteUserStorage(ENV, ME, storage.fetchImpl), 0);
  assert.equal(storage.calls.some((c) => c.method === "DELETE"), false);
  assert.equal(storage.buckets.get("document-images").size, 1);
});

test("withdrawal storage: a missing bucket counts as nothing to delete", async () => {
  const storage = fakeStorage({ avatars: [`${ME}/x.png`] }, { missingBuckets: ["document-images"] });
  assert.equal(await deleteUserStorage(ENV, ME, storage.fetchImpl), 1);
  assert.equal(storage.buckets.get("avatars").size, 0);
});

test("withdrawal storage: a failure part-way throws a retryable error and a retry finishes idempotently", async () => {
  const storage = fakeStorage({
    "document-images": [`${ME}/obsidian/${"a".repeat(64)}.webp`],
    avatars: [`${ME}/x.png`],
  }, { failDeletes: 1 });
  await assert.rejects(deleteUserStorage(ENV, ME, storage.fetchImpl), StorageCleanupError);
  assert.equal(storage.buckets.get("document-images").size, 1);
  assert.equal(await deleteUserStorage(ENV, ME, storage.fetchImpl), 2);
  assert.equal(await deleteUserStorage(ENV, ME, storage.fetchImpl), 0);
  assert.equal(storage.buckets.get("document-images").size + storage.buckets.get("avatars").size, 0);
});

test("withdrawal storage: names outside the own path returned by the listing are never deleted", async () => {
  const storage = fakeStorage(
    { "document-images": [`${ME}/obsidian/${"a".repeat(64)}.webp`, `${OTHER}/obsidian/${"a".repeat(64)}.webp`], avatars: [] },
    { extraListEntries: [{ name: `../${OTHER}/obsidian/${"a".repeat(64)}.webp`, id: "evil" }, { name: "..", id: null }, { name: "", id: "e" }] },
  );
  await deleteUserStorage(ENV, ME, storage.fetchImpl);
  assert.deepEqual([...storage.buckets.get("document-images")], [`${OTHER}/obsidian/${"a".repeat(64)}.webp`]);
  for (const call of storage.calls.filter((c) => c.method === "DELETE")) {
    assert.deepEqual(call.body.prefixes, [`${ME}/obsidian/${"a".repeat(64)}.webp`]);
  }
});

test("withdrawal storage: pages through more than one listing page", async () => {
  const many = Array.from({ length: 1205 }, (_, i) => `${ME}/obsidian/${String(i).padStart(64, "0")}.webp`);
  const storage = fakeStorage({ "document-images": many, avatars: [] });
  assert.equal(await deleteUserStorage(ENV, ME, storage.fetchImpl), 1205);
  assert.equal(storage.buckets.get("document-images").size, 0);
});

test("withdrawal storage: refuses a non-UUID subject and missing config before calling Storage", async () => {
  const storage = fakeStorage({ avatars: [`${OTHER}/z.png`] });
  for (const subject of ["", "..", `${ME}/..`, "*", OTHER.slice(0, 10)]) {
    await assert.rejects(deleteUserStorage(ENV, subject, storage.fetchImpl), StorageCleanupError);
  }
  await assert.rejects(deleteUserStorage({ SUPABASE_URL: ENV.SUPABASE_URL }, ME, storage.fetchImpl), StorageCleanupError);
  assert.equal(storage.calls.length, 0);
  assert.equal(isOwnStoragePath(ME, `${ME}/a/../b.png`), false);
  assert.equal(isOwnStoragePath(ME, `${OTHER}/b.png`), false);
  assert.equal(isOwnStoragePath(ME, `${ME}/obsidian/b.png`), true);
});

test("withdrawal storage: deep folders are fully deleted; nothing is reported done while folders remain", async () => {
  const deep = `${ME}/a/b/c/d/e/f/g/avatar.png`;
  const storage = fakeStorage({ "document-images": [], avatars: [deep, `${ME}/a/b/c/d/avatar.png`, `${OTHER}/a/b/c/d/e/x.png`] });
  assert.equal(await deleteUserStorage(ENV, ME, storage.fetchImpl), 2);
  assert.deepEqual([...storage.buckets.get("avatars")], [`${OTHER}/a/b/c/d/e/x.png`]);
});

test("withdrawal storage: a listing that never ends fails instead of reporting success", async () => {
  // 毎回新しいフォルダを返す壊れた一覧
  let n = 0;
  const fetchImpl = async (url) => {
    if (url.includes("/list/avatars")) return Response.json([{ name: `f${n += 1}`, id: null }]);
    if (url.includes("/list/")) return Response.json([]);
    return Response.json([]);
  };
  await assert.rejects(deleteUserStorage(ENV, ME, fetchImpl), StorageCleanupError);
});
