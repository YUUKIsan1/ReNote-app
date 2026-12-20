import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Client } from 'pg';
import { requireDisposableDb } from '../scripts/disposable-db.mjs';
import { saveFingerprint, serverMajor } from '../scripts/save-schema-fingerprint.mjs';
const url = process.env.SECURITY_UPGRADE_TEST_DATABASE_URL;
if (url) requireDisposableDb(url);
const query = readFileSync(new URL('../sql/ci/schema-fingerprint.sql', import.meta.url), 'utf8')
  .replace(/^BEGIN READ ONLY;$/m, '').replace(/^COMMIT;$/m, '');

async function fingerprint(change = '') {
  // Every mutation stays in one dedicated fixture connection and rolls back,
  // including when a query/assertion fails. No production URL is accepted.
  requireDisposableDb(url);
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    await client.query('BEGIN');
    if (change) await client.query(change);
    const result = await client.query(query);
    const results = Array.isArray(result) ? result : [result];
    return results.find(r => r.fields.some(f => f.name === 'fingerprint')).rows;
  } finally {
    try { await client.query('ROLLBACK'); } finally { await client.end(); }
  }
}
function row(rows, kind, name) {
  const result = rows.find(r => r.kind === kind && r.name === name);
  assert.ok(result, `missing ${kind}: ${name}`);
  return result;
}

test('owner fingerprint detects BYPASSRLS and new paths into maintenance roles', { skip: !url }, async () => {
  const original = await fingerprint();
  const bypass = await fingerprint('ALTER ROLE renote_prod_workers_writer BYPASSRLS;');
  assert.notEqual(row(original, 'role', 'renote_prod_workers_writer').fingerprint,
    row(bypass, 'role', 'renote_prod_workers_writer').fingerprint);
  const member = await fingerprint('CREATE ROLE renote_fingerprint_fixture NOLOGIN; GRANT renote_audit_scheduler TO renote_fingerprint_fixture;');
  row(member, 'role_membership', 'renote_fingerprint_fixture->renote_audit_scheduler');
  assert.deepEqual(await fingerprint(), original, 'role mutations must roll back completely');
});

test('owner attributes are separate from readable structure and RLS differences', { skip: !url }, async () => {
  const prepare = `
    CREATE ROLE renote_fingerprint_owner_fixture NOLOGIN;
    CREATE TABLE public.fingerprint_owner_fixture (id bigint NOT NULL);
    ALTER TABLE public.fingerprint_owner_fixture OWNER TO renote_fingerprint_owner_fixture;
    CREATE FUNCTION public.fingerprint_owner_function_fixture() RETURNS text LANGUAGE sql
      AS $$ SELECT 'fixture_function_private_marker'::text $$;
    ALTER FUNCTION public.fingerprint_owner_function_fixture() OWNER TO renote_fingerprint_owner_fixture;
    ALTER ROLE renote_fingerprint_owner_fixture SET renote.fixture_setting='fixture_setting_private_marker';
  `;
  const original = await fingerprint(prepare);
  const changedOwner = await fingerprint(prepare + 'ALTER ROLE renote_fingerprint_owner_fixture SUPERUSER BYPASSRLS;');
  const relationName = 'fingerprint_owner_fixture';
  const functionName = 'fingerprint_owner_function_fixture()';
  assert.deepEqual(row(original, 'relation', relationName), row(changedOwner, 'relation', relationName));
  assert.deepEqual(row(original, 'function', functionName), row(changedOwner, 'function', functionName));
  assert.notDeepEqual(row(original, 'owner', `relation:${relationName}`), row(changedOwner, 'owner', `relation:${relationName}`));
  assert.notDeepEqual(row(original, 'owner', `function:${functionName}`), row(changedOwner, 'owner', `function:${functionName}`));
  const changedRls = await fingerprint(prepare + 'ALTER TABLE public.fingerprint_owner_fixture DISABLE ROW LEVEL SECURITY;');
  const before = row(original, 'relation', relationName), after = row(changedRls, 'relation', relationName);
  assert.notEqual(before.fingerprint, after.fingerprint);
  assert.equal(before.definition.relrowsecurity, true);
  assert.equal(after.definition.relrowsecurity, false);
  assert.equal(row(original, 'column', `${relationName}.id`).definition.type, 'bigint');
  assert.equal(row(original, 'column', `${relationName}.id`).definition.not_null, true);
  assert.doesNotMatch(JSON.stringify(original), /fixture_(?:function|setting)_private_marker/);
  assert.equal((await fingerprint()).some(r => r.name.includes(relationName)), false, 'fixture objects must roll back');
});

test('relation ACLs follow the server major: PG17 MAINTAIN is fingerprinted, not ignored', { skip: !url }, async () => {
  const major = serverMajor(url);
  const original = await fingerprint();
  assert.deepEqual(row(original, 'environment', 'postgresql_major').definition, { major });
  const ownerMaintain = row(original, 'relation_acl', 'tasks').definition
    .some(a => a.role === 'postgres' && a.privilege === 'MAINTAIN');
  // PG17 adds MAINTAIN to the owner's default table ACL. A PG16 reference
  // therefore differs from a PG17 production DB on every relation_acl row.
  assert.equal(ownerMaintain, major >= 17);
  if (major < 17) return;
  const granted = await fingerprint('GRANT MAINTAIN ON public.tasks TO anon;');
  assert.notEqual(row(original, 'relation_acl', 'tasks').fingerprint, row(granted, 'relation_acl', 'tasks').fingerprint);
  assert.ok(row(granted, 'relation_acl', 'tasks').definition.some(a => a.role === 'anon' && a.privilege === 'MAINTAIN'));
  const viaDefault = await fingerprint(`
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT MAINTAIN ON TABLES TO anon;
    CREATE TABLE public.fingerprint_maintain_fixture (id bigint);`);
  assert.ok(row(viaDefault, 'relation_acl', 'fingerprint_maintain_fixture').definition.some(a => a.role === 'anon' && a.privilege === 'MAINTAIN'));
  assert.ok(row(viaDefault, 'default_acl', 'postgres:public:r').definition.some(a => a.role === 'anon' && a.privilege === 'MAINTAIN'));
  assert.deepEqual(await fingerprint(), original, 'MAINTAIN fixtures must roll back');
});

test('saved reference CSV is labelled with, and refuses, the server major', { skip: !url }, () => {
  const major = serverMajor(url);
  const dir = mkdtempSync(path.join(tmpdir(), 'renote-fingerprint-'));
  try {
    const output = path.join(dir, 'reference.csv');
    const saved = saveFingerprint(url, output, String(major));
    assert.equal(saved.major, major);
    // Full server_version (for the record) must belong to the same major.
    assert.match(saved.serverVersion, new RegExp(`^${major}\\.[0-9]+`));
    assert.match(saved.client, /^psql \(PostgreSQL\) [0-9]+/);
    assert.match(readFileSync(output, 'utf8'), new RegExp(`^environment,postgresql_major,[0-9a-f]{32},"\\{""major"": ${major}\\}"$`, 'm'));
    const wrong = path.join(dir, 'wrong.csv');
    assert.throws(() => saveFingerprint(url, wrong, String(major === 17 ? 16 : 17)), /major mismatch/);
    assert.equal(existsSync(wrong), false, 'a mismatched major must not write a reference');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
