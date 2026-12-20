import assert from "node:assert/strict";
import test from "node:test";
import { SignJWT } from "jose";
import { createWorker } from "../src/index.ts";
import {
  importDocuments,
  queryImportQuota,
  normalizeImportAliases,
  normalizeImportPath,
  normalizeImportTags,
  validateImportItem,
} from "../src/document-import.ts";
import { importQuotaFor, resolveImportEntitlement } from "../src/import-quota.ts";

test("import path: rejects traversal, absolute, backslash, drive letters, dotfiles and non-md", () => {
  assert.equal(normalizeImportPath("仕事/会議.md"), "仕事/会議.md");
  assert.equal(normalizeImportPath("Cafe\u0301.md"), "Café.md");
  for (const bad of [
    "../x.md", "a/../x.md", "/abs.md", "C:/x.md", "a\\b.md", ".obsidian/app.md", "a/.trash/x.md",
    "a//b.md", "x.txt", "a/./b.md", "a\u0000.md", "a\nb.md", " a.md", "", 1, null, `${"a".repeat(510)}.md`,
  ]) {
    assert.equal(normalizeImportPath(bad), null, String(bad));
  }
});

test("import item: title falls back to file name, body limit is UTF-8 bytes, NUL is rejected", () => {
  assert.deepEqual(validateImportItem({ path: "a/会議.md", body: "x" }), {
    path: "a/会議.md", title: "会議", body: "x", tags: [], aliases: [],
  });
  assert.equal(validateImportItem({ path: "a.md", body: "あ".repeat(349_526) }).reason, "too_large");
  assert.equal(validateImportItem({ path: "a.md", body: "a\u0000" }).reason, "invalid_body");
  // review: 本文は NFC にしない（コード中の結合文字の意味を変えない）。
  const decomposed = "```js\nconst value = \"e\u0301\";\n```\nCafe\u0301";
  assert.equal(validateImportItem({ path: "a.md", body: decomposed }).body, decomposed);
  assert.equal(validateImportItem({ path: "a.md", body: 1 }).reason, "invalid_body");
  assert.equal(validateImportItem({ path: "../a.md", body: "" }).reason, "invalid_path");
  assert.equal(validateImportItem({ path: "a.md", body: "", title: "t\u0007" }).title, "a");
});

test("import tags and aliases are normalized and capped", () => {
  assert.deepEqual(normalizeImportTags(["#Work", "a/b", "work", "<script>", 3, "x".repeat(33)]), ["work", "a-b"]);
  assert.equal(normalizeImportTags(Array.from({ length: 20 }, (_, i) => `t${i}`)).length, 12);
  assert.deepEqual(normalizeImportAliases([" 別名 ", "別名", "ALT", "alt", "", "a\nb", 1]), ["別名", "ALT"]);
  assert.equal(normalizeImportAliases(Array.from({ length: 30 }, (_, i) => `a${i}`)).length, 20);
});

function fakeClient({ ownedProject = true, existing = new Set(), markdownUsed = 0, imageUsed = null } = {}) {
  const calls = [];
  let nextId = 100;
  return {
    calls,
    async query(text, values) {
      calls.push({ text, values });
      if (/^SELECT id FROM projects/.test(text)) return { rows: ownedProject ? [{ id: values[0] }] : [] };
      if (/octet_length\(excerpt\)/.test(text)) return { rows: [{ used: String(markdownUsed) }] };
      if (/to_regprocedure/.test(text)) return { rows: [{ ok: imageUsed !== null }] };
      if (/document_images_used_bytes_for\(u\.supabase_id\)/.test(text)) return { rows: [{ used: String(imageUsed) }] };
      if (/^\s*INSERT INTO documents/.test(text)) {
        const path = values[7];
        if (existing.has(path)) return { rows: [] };
        existing.add(path);
        return { rows: [{ id: String(nextId++) }] };
      }
      return { rows: [] };
    },
  };
}

test("importDocuments: owner-scoped project check, skip existing/duplicate/invalid, one transaction", async () => {
  const client = fakeClient({ existing: new Set(["既存.md"]) });
  const result = await importDocuments(client, "7", {
    project_id: "3",
    documents: [
      { path: "a.md", body: "A", tags: ["x"], aliases: ["エー"] },
      { path: "既存.md", body: "B" },
      { path: "a.md", body: "again" },
      { path: "../evil.md", body: "C" },
    ],
  });
  assert.deepEqual(result.created, [{ path: "a.md", id: "100" }]);
  assert.deepEqual(result.skipped, [
    { path: "既存.md", reason: "exists" },
    { path: "a.md", reason: "duplicate" },
    { path: "../evil.md", reason: "invalid_path" },
  ]);
  assert.equal(client.calls[0].text, "BEGIN");
  assert.match(client.calls[1].text, /user_id = \$2::bigint/);
  assert.deepEqual(client.calls[1].values, ["3", "7"]);
  const insert = client.calls.find((c) => /INSERT INTO documents/.test(c.text));
  assert.match(insert.text, /ON CONFLICT \(user_id, external_source, external_id\)/);
  assert.match(insert.text, /DO NOTHING/);
  assert.doesNotMatch(insert.text, /DO UPDATE/);
  assert.deepEqual(insert.values, ["7", "a", "A", "3", ["x"], ["エー"], "obsidian", "a.md"]);
  assert.equal(client.calls.at(-1).text, "COMMIT");
});

test("importDocuments: a project the user does not own is not-found and nothing is inserted", async () => {
  const client = fakeClient({ ownedProject: false });
  await assert.rejects(
    importDocuments(client, "7", { project_id: "9", documents: [{ path: "a.md", body: "" }] }),
    { name: "OwnedProjectNotFoundError" },
  );
  assert.equal(client.calls.some((c) => /INSERT INTO documents/.test(c.text)), false);
  assert.equal(client.calls.at(-1).text, "ROLLBACK");
});

test("importDocuments: rejects empty and >50 batches", async () => {
  for (const documents of [[], Array.from({ length: 51 }, (_, i) => ({ path: `${i}.md`, body: "" })), "x", undefined]) {
    await assert.rejects(importDocuments(fakeClient(), "7", { documents }), { name: "DocumentValidationError" });
  }
});

const issuer = "https://example.supabase.co/auth/v1";
const secret = "a-test-secret-with-enough-entropy";
const subject = "2f1cc6e1-8f0b-4db9-929f-511e157fe821";
const baseEnv = {
  FRONTEND_URLS: "http://localhost:3000",
  SUPABASE_URL: "https://example.supabase.co",
  SUPABASE_JWT_SECRET: secret,
};
async function token() {
  return new SignJWT({ role: "authenticated" })
    .setProtectedHeader({ alg: "HS256" }).setSubject(subject).setIssuer(issuer)
    .setAudience("authenticated").setIssuedAt().setExpirationTime("5m")
    .sign(new TextEncoder().encode(secret));
}

test("POST /api/v1/documents/import: routes to the writer, rate-limits per subject, requires auth", async () => {
  const calls = [];
  const worker = createWorker(() => ({
    async importDocuments(input) { calls.push(input); return { created: [], skipped: [] }; },
  }));
  const keys = [];
  const binding = { async limit({ key }) { keys.push(key); return { success: keys.length <= 1 }; } };
  const env = { ...baseEnv, RATE_LIMIT_IMPORT: binding };
  const url = "https://worker.example/api/v1/documents/import";
  const body = JSON.stringify({ documents: [{ path: "a.md", body: "" }] });
  const headers = { authorization: `Bearer ${await token()}`, "content-type": "application/json" };

  const ok = await worker.fetch(new Request(url, { method: "POST", headers, body }), env);
  assert.equal(ok.status, 200);
  assert.deepEqual(calls, [{ documents: [{ path: "a.md", body: "" }] }]);

  const limited = await worker.fetch(new Request(url, { method: "POST", headers, body }), env);
  assert.equal(limited.status, 429);
  assert.deepEqual(keys, [`import:${subject}`, `import:${subject}`]);
  assert.equal(calls.length, 1);

  const anon = await worker.fetch(new Request(url, { method: "POST", headers: { "content-type": "application/json" }, body }), env);
  assert.equal(anon.status, 401);

  const get = await worker.fetch(new Request(url, { headers }), { ...baseEnv });
  assert.equal(get.status, 404);
});

// 利用者ごとの本文の上限（無料枠 5MB、暫定値）。
test("importDocuments: skips items past the per-user Markdown cap with quota_exceeded, under a per-user lock", async () => {
  const MiB = 1_048_576;
  const client = fakeClient({ markdownUsed: 5 * MiB - 10 });
  const result = await importDocuments(client, "7", {
    documents: [
      { path: "small.md", body: "12345" },
      { path: "big.md", body: "x".repeat(6) },
      { path: "fits.md", body: "abcde" },
      { path: "next.md", body: "a" },
    ],
  });
  assert.deepEqual(result.created.map((c) => c.path), ["small.md", "fits.md"]);
  assert.deepEqual(result.skipped, [
    { path: "big.md", reason: "quota_exceeded" },
    { path: "next.md", reason: "quota_exceeded" },
  ]);
  assert.ok(client.calls.some((c) => /pg_advisory_xact_lock/.test(c.text) && c.values[0] === "7"));
  const usage = client.calls.find((c) => /octet_length\(excerpt\)/.test(c.text));
  assert.deepEqual(usage.values, ["7", "obsidian"]);
  assert.equal(client.calls.at(-1).text, "COMMIT");
});

test("queryImportQuota: reports Markdown and image usage with the free-tier limits", async () => {
  const client = fakeClient({ markdownUsed: 1234, imageUsed: 5678 });
  assert.deepEqual(await queryImportQuota(client, "7"), {
    markdown: { used_bytes: 1234, limit_bytes: 5 * 1_048_576 },
    images: { used_bytes: 5678, limit_bytes: 20 * 1_048_576 },
  });
  const usage = client.calls.find((c) => /document_images_used_bytes_for/.test(c.text) && c.values);
  assert.deepEqual(usage.values, ["7"]);
  // Storage の関数がない環境では画像の使用量は null（不明）
  assert.equal((await queryImportQuota(fakeClient(), "7")).images.used_bytes, null);
  assert.deepEqual(importQuotaFor({ plan: "unlimited" }), { markdownBytes: null, imageBytes: null });
  assert.deepEqual(await resolveImportEntitlement("7"), { plan: "free" });
});

test("GET /api/v1/documents/import/quota: requires auth and reads through the owner-scoped reader", async () => {
  const worker = createWorker(() => ({
    async getImportQuota() { return { markdown: { used_bytes: 1, limit_bytes: 2 }, images: { used_bytes: 4, limit_bytes: 3 } }; },
  }));
  const url = "https://worker.example/api/v1/documents/import/quota";
  const unauth = await worker.fetch(new Request(url), baseEnv);
  assert.equal(unauth.status, 401);
  const ok = await worker.fetch(new Request(url, { headers: { authorization: `Bearer ${await token()}` } }), baseEnv);
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { markdown: { used_bytes: 1, limit_bytes: 2 }, images: { used_bytes: 4, limit_bytes: 3 } });
});
