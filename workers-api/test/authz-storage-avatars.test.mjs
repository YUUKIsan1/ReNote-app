import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { authzDbUrl, authzInitOnce, makeAuthzDb } from "./helpers/authz-db.mjs";

// Storage (avatars) authorization regression tests (, policy fix in ).
// Applies workers-api/sql/storage/supabase_avatars.sql verbatim onto a minimal stub of the
// Supabase storage schema inside the disposable Postgres, then exercises the
// policies through the real RLS machinery by SET ROLE-ing into
// `authenticated`/`anon` — no mocks.
const DB_READY = Boolean(authzDbUrl());

const POLICY_PATH = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..", "sql", "storage", "supabase_avatars.sql",
);
// the document-images bucket shares the storage stub (one init marker).
const DOCUMENT_IMAGES_POLICY_PATH = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..", "sql", "storage", "supabase_document_images.sql",
);

// Storage schema init is serialized across parallel test processes via the
// same advisory-lock marker the public fixture uses (see helpers/authz-db.mjs).
const STORAGE_INIT_SQL = `
DROP SCHEMA IF EXISTS storage CASCADE;
DROP SCHEMA IF EXISTS auth CASCADE;
CREATE SCHEMA storage;
CREATE SCHEMA auth;
CREATE TABLE IF NOT EXISTS storage.buckets (
  id text PRIMARY KEY, name text NOT NULL, public boolean NOT NULL DEFAULT false,
  file_size_limit bigint, allowed_mime_types text[]);
CREATE TABLE IF NOT EXISTS storage.objects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  bucket_id text REFERENCES storage.buckets(id),
  name text,
  owner uuid,
  metadata jsonb,
  created_at timestamptz DEFAULT now(),
  updated_at timestamptz DEFAULT now());
ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid
  LANGUAGE sql STABLE AS $func$
    SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid
  $func$;
DO $setup$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    CREATE ROLE anon NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    CREATE ROLE authenticated NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'renote_prod_workers_reader') THEN
    CREATE ROLE renote_prod_workers_reader NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'renote_prod_workers_writer') THEN
    CREATE ROLE renote_prod_workers_writer NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'workers_reader') THEN
    CREATE ROLE workers_reader NOLOGIN;
  END IF;
END $setup$;
GRANT USAGE ON SCHEMA storage TO anon, authenticated;
-- 実際の Supabase と同じく public スキーマも使える（の容量関数は public に置く）。
GRANT USAGE ON SCHEMA public TO anon, authenticated;
GRANT USAGE ON SCHEMA public TO renote_prod_workers_reader, renote_prod_workers_writer, workers_reader;
GRANT SELECT ON storage.buckets TO anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON storage.objects TO anon, authenticated;
`;

async function prepareStorageSchema(client) {
  await authzInitOnce(
    client,
    "storage._authz_fixture",
    `${STORAGE_INIT_SQL}\n${readFileSync(POLICY_PATH, "utf8")}\n${readFileSync(DOCUMENT_IMAGES_POLICY_PATH, "utf8")}`,
  );
}

async function asRole(client, role, sub) {
  await client.query(`SET ROLE ${role}`);
  await client.query("SELECT set_config('request.jwt.claim.sub', $1, false)", [sub ?? ""]);
}

async function resetRole(client) {
  await client.query("RESET ROLE");
}

test("avatars: anonymous callers cannot list objects", { skip: !DB_READY }, async (t) => {
  const { client } = await makeAuthzDb();
  await prepareStorageSchema(client);
  t.after(() => client.release());

  const ownerSub = crypto.randomUUID();
  const { rows } = await client.query(
    "INSERT INTO storage.objects (bucket_id, name, owner) VALUES ('avatars', $1, $2) RETURNING id",
    [`${ownerSub}/avatar.png`, ownerSub],
  );
  assert.equal(rows.length, 1);

  await asRole(client, "anon", null);
  const listed = await client.query("SELECT id FROM storage.objects WHERE bucket_id = 'avatars'");
  await resetRole(client);
  assert.equal(listed.rows.length, 0);
});

test("avatars: authenticated user sees only their own path", { skip: !DB_READY }, async (t) => {
  const { client } = await makeAuthzDb();
  await prepareStorageSchema(client);
  t.after(() => client.release());

  const ownerSub = crypto.randomUUID();
  const otherSub = crypto.randomUUID();
  await client.query(
    "INSERT INTO storage.objects (bucket_id, name, owner) VALUES ('avatars', $1, $2), ('avatars', $3, $4)",
    [`${ownerSub}/a.png`, ownerSub, `${otherSub}/b.png`, otherSub],
  );

  await asRole(client, "authenticated", ownerSub);
  const { rows } = await client.query("SELECT name FROM storage.objects WHERE bucket_id = 'avatars'");
  await resetRole(client);
  assert.deepEqual(rows.map((r) => r.name), [`${ownerSub}/a.png`]);
});

test("avatars: writes to another user's path are denied", { skip: !DB_READY }, async (t) => {
  const { client } = await makeAuthzDb();
  await prepareStorageSchema(client);
  t.after(() => client.release());

  const ownerSub = crypto.randomUUID();
  const otherSub = crypto.randomUUID();
  await client.query(
    "INSERT INTO storage.objects (bucket_id, name, owner) VALUES ('avatars', $1, $2)",
    [`${ownerSub}/a.png`, ownerSub],
  );

  await asRole(client, "authenticated", otherSub);
  try {
    // INSERT into another user's path fails the WITH CHECK.
    await assert.rejects(
      client.query("INSERT INTO storage.objects (bucket_id, name, owner) VALUES ('avatars', $1, $2)",
        [`${ownerSub}/stolen.png`, otherSub]),
      /row-level security/i,
    );
    // UPDATE/DELETE of another user's object silently affect 0 rows (USING clause).
    const updated = await client.query(
      "UPDATE storage.objects SET name = $1 WHERE bucket_id = 'avatars' AND name = $2",
      [`${otherSub}/hijack.png`, `${ownerSub}/a.png`],
    );
    assert.equal(updated.rowCount, 0);
    const deleted = await client.query(
      "DELETE FROM storage.objects WHERE bucket_id = 'avatars' AND name = $1",
      [`${ownerSub}/a.png`],
    );
    assert.equal(deleted.rowCount, 0);
  } finally {
    await resetRole(client);
  }

  const { rows } = await client.query(
    "SELECT name FROM storage.objects WHERE bucket_id = 'avatars' AND owner = $1",
    [ownerSub],
  );
  assert.deepEqual(rows.map((r) => r.name), [`${ownerSub}/a.png`]);
});

test("avatars: owner can write, read and delete their own path", { skip: !DB_READY }, async (t) => {
  const { client } = await makeAuthzDb();
  await prepareStorageSchema(client);
  t.after(() => client.release());

  const ownerSub = crypto.randomUUID();
  await asRole(client, "authenticated", ownerSub);
  try {
    await client.query(
      "INSERT INTO storage.objects (bucket_id, name, owner) VALUES ('avatars', $1, $2)",
      [`${ownerSub}/a.png`, ownerSub],
    );
    const { rows } = await client.query(
      "SELECT name FROM storage.objects WHERE bucket_id = 'avatars'",
    );
    assert.deepEqual(rows.map((r) => r.name), [`${ownerSub}/a.png`]);
    const deleted = await client.query(
      "DELETE FROM storage.objects WHERE bucket_id = 'avatars' AND name = $1",
      [`${ownerSub}/a.png`],
    );
    assert.equal(deleted.rowCount, 1);
  } finally {
    await resetRole(client);
  }
});

// ---- document-images (public URL display, no listing, own path only) ----
const hash = "a".repeat(64);

test("document-images: bucket is public with size and MIME limits (no SVG)", { skip: !DB_READY }, async (t) => {
  const { client } = await makeAuthzDb();
  await prepareStorageSchema(client);
  t.after(() => client.release());
  const { rows } = await client.query(
    "SELECT public, file_size_limit::text AS limit, allowed_mime_types FROM storage.buckets WHERE id = 'document-images'",
  );
  assert.deepEqual(rows[0], {
    public: true, limit: "5242880",
    allowed_mime_types: ["image/png", "image/jpeg", "image/gif", "image/webp"],
  });
});

test("document-images: anonymous and other users cannot list; owner sees only their own path", { skip: !DB_READY }, async (t) => {
  const { client } = await makeAuthzDb();
  await prepareStorageSchema(client);
  t.after(() => client.release());
  const ownerSub = crypto.randomUUID();
  const otherSub = crypto.randomUUID();
  await client.query(
    "INSERT INTO storage.objects (bucket_id, name, owner) VALUES ('document-images', $1, $2), ('document-images', $3, $4)",
    [`${ownerSub}/obsidian/${hash}.png`, ownerSub, `${otherSub}/obsidian/${hash}.png`, otherSub],
  );
  await asRole(client, "anon", null);
  const anon = await client.query("SELECT id FROM storage.objects WHERE bucket_id = 'document-images'");
  await resetRole(client);
  assert.equal(anon.rows.length, 0);

  await asRole(client, "authenticated", ownerSub);
  const own = await client.query("SELECT name FROM storage.objects WHERE bucket_id = 'document-images'");
  await resetRole(client);
  assert.deepEqual(own.rows.map((r) => r.name), [`${ownerSub}/obsidian/${hash}.png`]);
});

test("document-images: owner uploads only hashed names under their obsidian path; no overwrite; others denied", { skip: !DB_READY }, async (t) => {
  const { client } = await makeAuthzDb();
  await prepareStorageSchema(client);
  t.after(() => client.release());
  const ownerSub = crypto.randomUUID();
  const otherSub = crypto.randomUUID();
  const good = `${ownerSub}/obsidian/${hash}.webp`;

  await asRole(client, "authenticated", ownerSub);
  try {
    await client.query("INSERT INTO storage.objects (bucket_id, name, owner) VALUES ('document-images', $1, $2)", [good, ownerSub]);
    for (const bad of [
      `${ownerSub}/obsidian/${hash}.svg`,
      `${ownerSub}/obsidian/name.png`,
      `${ownerSub}/other/${hash}.png`,
      `${ownerSub}/obsidian/../${hash}.png`,
      `${ownerSub}/obsidian/${hash}.html`,
    ]) {
      await assert.rejects(
        client.query("INSERT INTO storage.objects (bucket_id, name, owner) VALUES ('document-images', $1, $2)", [bad, ownerSub]),
        /row-level security/i,
        bad,
      );
    }
    const updated = await client.query(
      "UPDATE storage.objects SET name = $1 WHERE bucket_id = 'document-images' AND name = $2",
      [`${ownerSub}/obsidian/${"b".repeat(64)}.png`, good],
    );
    assert.equal(updated.rowCount, 0);
  } finally {
    await resetRole(client);
  }

  await asRole(client, "authenticated", otherSub);
  try {
    await assert.rejects(
      client.query("INSERT INTO storage.objects (bucket_id, name, owner) VALUES ('document-images', $1, $2)",
        [`${ownerSub}/obsidian/${"c".repeat(64)}.png`, otherSub]),
      /row-level security/i,
    );
    const deleted = await client.query("DELETE FROM storage.objects WHERE bucket_id = 'document-images' AND name = $1", [good]);
    assert.equal(deleted.rowCount, 0);
  } finally {
    await resetRole(client);
  }

  await asRole(client, "authenticated", ownerSub);
  try {
    const deleted = await client.query("DELETE FROM storage.objects WHERE bucket_id = 'document-images' AND name = $1", [good]);
    assert.equal(deleted.rowCount, 1);
  } finally {
    await resetRole(client);
  }
});

// per-user image cap (free tier 20MB, provisional) enforced by the INSERT policy.
test("document-images: the cap counts known sizes strictly; unknown size allows at most one past; others are unaffected", { skip: !DB_READY }, async (t) => {
  const { client } = await makeAuthzDb();
  await prepareStorageSchema(client);
  t.after(() => client.release());
  const ownerSub = crypto.randomUUID();
  const otherSub = crypto.randomUUID();
  const name = (sub, n) => `${sub}/obsidian/${String(n).repeat(64).slice(0, 64)}.webp`;
  const cap = 20 * 1_048_576;
  const insert = (sub, n, size) => client.query(
    "INSERT INTO storage.objects (bucket_id, name, owner, metadata) VALUES ('document-images', $1, $2, $3)",
    [name(sub, n), sub, size === undefined ? null : { size }],
  );

  await asRole(client, "authenticated", ownerSub);
  try {
    const quota = await client.query("SELECT public.document_images_quota_bytes()::text AS q");
    assert.equal(quota.rows[0].q, String(cap));
    await insert(ownerSub, 1, cap - 10);
    // サイズが分かるときは「合計＋今回 ≦ 上限」
    await assert.rejects(insert(ownerSub, 2, 11), /row-level security/i);
    await insert(ownerSub, 3, 10);
    assert.equal((await client.query("SELECT public.document_images_used_bytes()::text AS u")).rows[0].u, String(cap));
    // 上限ちょうどなら、サイズ不明でも拒否
    await assert.rejects(insert(ownerSub, 4), /row-level security/i);
  } finally {
    await resetRole(client);
  }

  await asRole(client, "authenticated", otherSub);
  try {
    // 他人の使用量は見えない（自分の分だけ）。サイズ不明でも上限未満なら1枚まで。
    assert.equal((await client.query("SELECT public.document_images_used_bytes()::text AS u")).rows[0].u, "0");
    await insert(otherSub, 5)
    await assert.rejects(
      client.query("SELECT public.document_images_used_bytes_for($1::uuid)", [ownerSub]),
      /permission denied/i,
    );
  } finally {
    await resetRole(client);
  }
});

test("document-images: concurrent uploads by the same owner cannot exceed the cap", { skip: !DB_READY }, async (t) => {
  const { client, pool } = await makeAuthzDb();
  await prepareStorageSchema(client);
  const second = await pool.connect();
  t.after(() => { client.release(); second.release(); });
  const ownerSub = crypto.randomUUID();
  const name = (n) => `${ownerSub}/obsidian/${String(n).repeat(64).slice(0, 64)}.webp`;
  const MiB = 1_048_576;
  const sql = "INSERT INTO storage.objects (bucket_id, name, owner, metadata) VALUES ('document-images', $1, $2, $3)";

  await asRole(client, "authenticated", ownerSub);
  await client.query(sql, [name(1), ownerSub, { size: 19 * MiB }]);
  try {
    await client.query("BEGIN");
    await asRole(second, "authenticated", ownerSub);
    await second.query("BEGIN");
    await client.query(sql, [name(2), ownerSub, { size: 1 * MiB }]);
    // 2本目は1本目のロック解放（commit）まで待ち、commit 後の合計で判定される
    const pending = second.query(sql, [name(3), ownerSub, { size: 1 * MiB }]).then(() => "ok", (error) => error);
    await new Promise((r) => setTimeout(r, 200));
    await client.query("COMMIT");
    const outcome = await pending;
    assert.match(String(outcome?.message ?? outcome), /row-level security/i);
    await second.query("ROLLBACK");
    assert.equal((await client.query("SELECT public.document_images_used_bytes()::text AS u")).rows[0].u, String(20 * MiB));
  } finally {
    await client.query("ROLLBACK").catch(() => undefined);
    await second.query("ROLLBACK").catch(() => undefined);
    await resetRole(client);
    await resetRole(second);
  }
});

test("document-images: production and staging Workers roles can read a user's image usage; authenticated cannot", { skip: !DB_READY }, async (t) => {
  const { client } = await makeAuthzDb();
  await prepareStorageSchema(client);
  t.after(() => client.release());
  const ownerSub = crypto.randomUUID();
  await client.query(
    "INSERT INTO storage.objects (bucket_id, name, owner, metadata) VALUES ('document-images', $1, $2, $3)",
    [`${ownerSub}/obsidian/${"d".repeat(64)}.webp`, ownerSub, { size: 19 * 1_048_576 }],
  );
  for (const role of ["renote_prod_workers_reader", "renote_prod_workers_writer", "workers_reader"]) {
    await client.query(`SET ROLE ${role}`);
    try {
      const used = await client.query("SELECT public.document_images_used_bytes_for($1::uuid)::text AS u", [ownerSub]);
      assert.equal(used.rows[0].u, String(19 * 1_048_576), role);
      const quota = await client.query("SELECT public.document_images_quota_bytes()::text AS q");
      assert.equal(quota.rows[0].q, String(20 * 1_048_576), role);
    } finally {
      await resetRole(client);
    }
  }
  await asRole(client, "authenticated", ownerSub);
  try {
    await assert.rejects(client.query("SELECT public.document_images_used_bytes_for($1::uuid)", [ownerSub]), /permission denied/i);
  } finally {
    await resetRole(client);
  }
});

// 退会を始めた（開始記録あり）・退会済み（withdrawn_users）の uid は document-images / avatars に書き込めない。
async function withdrawalTablesReady(client) {
  const { rows } = await client.query(
    "SELECT to_regclass('public.withdrawal_storage_cleanups') IS NOT NULL AS c, to_regclass('public.withdrawn_users') IS NOT NULL AS w");
  return rows[0].c && rows[0].w;
}

async function tryInsert(client, sub, bucket, name, size = 10) {
  await asRole(client, "authenticated", sub);
  try {
    await client.query("SAVEPOINT up");
    await client.query(
      "INSERT INTO storage.objects (bucket_id, name, owner, metadata) VALUES ($1, $2, $3, jsonb_build_object('size', $4::bigint))",
      [bucket, name, sub, size]);
    await client.query("RELEASE SAVEPOINT up");
    return true;
  } catch {
    await client.query("ROLLBACK TO SAVEPOINT up");
    return false;
  } finally {
    await resetRole(client);
  }
}

const hashName = (sub) => `${sub}/obsidian/${"a".repeat(63)}${Math.floor(Math.random() * 10)}.png`;

test("withdrawal: once the withdrawal is marked, the uid cannot upload or overwrite in document-images / avatars; others are unaffected", { skip: !DB_READY }, async (t) => {
  const { client } = await makeAuthzDb();
  await prepareStorageSchema(client);
  t.after(() => client.release());
  if (!(await withdrawalTablesReady(client))) return t.skip("withdrawal tables missing in fixture");

  const me = crypto.randomUUID();
  const other = crypto.randomUUID();
  await client.query("BEGIN");
  try {
    assert.equal(await tryInsert(client, me, "avatars", `${me}/before.png`), true, "退会前は書ける");
    await client.query("INSERT INTO public.withdrawal_storage_cleanups (supabase_id) VALUES ($1)", [me]);

    assert.equal(await tryInsert(client, me, "avatars", `${me}/after.png`), false);
    assert.equal(await tryInsert(client, me, "document-images", hashName(me)), false);
    // 既存ファイルの上書き（UPDATE）も不可。
    await client.query("SAVEPOINT upd");
    await asRole(client, "authenticated", me);
    const updated = await client.query(
      "UPDATE storage.objects SET metadata = '{}'::jsonb WHERE bucket_id = 'avatars' AND name = $1 RETURNING id", [`${me}/before.png`])
      .then((r) => r.rowCount, () => 0);
    await client.query("ROLLBACK TO SAVEPOINT upd");
    await resetRole(client);
    assert.equal(updated, 0);

    // 他の利用者は影響を受けない。
    assert.equal(await tryInsert(client, other, "avatars", `${other}/a.png`), true);
    assert.equal(await tryInsert(client, other, "document-images", hashName(other)), true);
  } finally {
    await client.query("ROLLBACK");
  }
});

test("withdrawal: a withdrawn uid (tombstone, mark already cleared) still cannot upload", { skip: !DB_READY }, async (t) => {
  const { client } = await makeAuthzDb();
  await prepareStorageSchema(client);
  t.after(() => client.release());
  if (!(await withdrawalTablesReady(client))) return t.skip("withdrawal tables missing in fixture");

  const me = crypto.randomUUID();
  await client.query("BEGIN");
  try {
    await client.query("INSERT INTO public.withdrawn_users (supabase_id) VALUES ($1)", [me]);
    assert.equal(await tryInsert(client, me, "avatars", `${me}/x.png`), false);
    assert.equal(await tryInsert(client, me, "document-images", hashName(me)), false);
  } finally {
    await client.query("ROLLBACK");
  }
});

test("withdrawal: after a Storage failure the mark is removed and the uid can upload again; after the DB delete the block stays", { skip: !DB_READY }, async (t) => {
  const { client } = await makeAuthzDb();
  await prepareStorageSchema(client);
  t.after(() => client.release());
  if (!(await withdrawalTablesReady(client))) return t.skip("withdrawal tables missing in fixture");

  const me = crypto.randomUUID();
  await client.query("BEGIN");
  try {
    // 退会開始 → Storage 503 → 記録を消す（runWithdrawal の解除と同じ SQL）。
    await client.query("INSERT INTO public.withdrawal_storage_cleanups (supabase_id) VALUES ($1) ON CONFLICT (supabase_id) DO NOTHING", [me]);
    assert.equal(await tryInsert(client, me, "avatars", `${me}/during.png`), false);
    await client.query("DELETE FROM public.withdrawal_storage_cleanups WHERE supabase_id = $1::uuid", [me]);
    assert.equal(await tryInsert(client, me, "avatars", `${me}/restored.png`), true, "アカウントは元に戻り、アップロードできる");
    assert.equal(await tryInsert(client, me, "document-images", hashName(me)), true);

    // 再退会 → DB 削除まで進む（tombstone）→ auth 失敗で記録は残る。
    await client.query("INSERT INTO public.withdrawal_storage_cleanups (supabase_id) VALUES ($1) ON CONFLICT (supabase_id) DO NOTHING", [me]);
    await client.query("INSERT INTO public.withdrawn_users (supabase_id) VALUES ($1)", [me]);
    assert.equal(await tryInsert(client, me, "avatars", `${me}/after-db.png`), false);
    assert.equal(await tryInsert(client, me, "document-images", hashName(me)), false);
  } finally {
    await client.query("ROLLBACK");
  }
});
