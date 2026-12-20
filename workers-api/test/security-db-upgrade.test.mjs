import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { requireDisposableDb } from '../scripts/disposable-db.mjs';
import { applyCandidateSql, assertExposure, loadSchema } from '../scripts/security-db.mjs';

const url = process.env.SECURITY_UPGRADE_TEST_DATABASE_URL;
// Validate BEFORE any SQL/spawn, including cleanup. Unset URLs only skip.
if (url) requireDisposableDb(url);
const psql = (sql) => {
  requireDisposableDb(url);
  const result = spawnSync('psql', [url, '-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-c', sql], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
};

test('destructive fixtures reject remote and non-dedicated database URLs', () => {
  for (const target of ['postgres://localhost/production', 'postgres://localhost/renote_legacy', 'postgres://example.com/renote_security', 'postgres://localhost/renote_security?host=example.com']) {
    assert.throws(() => requireDisposableDb(target), /dedicated/);
  }
  assert.equal(requireDisposableDb('postgres://localhost/renote_security_test'), 'postgres://localhost/renote_security_test');
});

test('candidate SQL is checked without repairing weakened RLS or grants', { skip: !url }, () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'renote-upgrade-fixture-'));
  let sequence = 0;
  function apply(sql) {
    const name = `fixture-${++sequence}-production.sql`;
    writeFileSync(path.join(dir, name), sql);
    applyCandidateSql(url, dir, [name]);
  }
  try {
    assertExposure(url);
    assert.throws(() => loadSchema(url), /requires an empty public schema/);
    assertExposure(url);
    apply('CREATE TABLE public.upgrade_fixture (id bigint PRIMARY KEY);');
    assertExposure(url);
    for (const [breakSql, message, inspect, repair] of [
      ['ALTER TABLE public.tasks DISABLE ROW LEVEL SECURITY', /public.tasks does not have RLS enabled/, "SELECT NOT relrowsecurity FROM pg_class WHERE oid='public.tasks'::regclass", 'ALTER TABLE public.tasks ENABLE ROW LEVEL SECURITY'],
      ['GRANT SELECT ON public.tasks TO anon', /anon keeps privileges on public.tasks/, "SELECT has_table_privilege('anon','public.tasks','SELECT')", 'REVOKE SELECT ON public.tasks FROM anon'],
      ['GRANT INSERT ON public.withdrawn_users TO renote_prod_workers_writer', /writer must not INSERT public\.withdrawn_users at table level/, "SELECT has_table_privilege('renote_prod_workers_writer','public.withdrawn_users','INSERT')", 'REVOKE INSERT ON public.withdrawn_users FROM renote_prod_workers_writer; GRANT INSERT(supabase_id,email) ON public.withdrawn_users TO renote_prod_workers_writer'],
      ['GRANT INSERT(withdrawn_at) ON public.withdrawn_users TO renote_prod_workers_writer', /writer must not INSERT public\.withdrawn_users\.withdrawn_at/, "SELECT has_column_privilege('renote_prod_workers_writer','public.withdrawn_users','withdrawn_at','INSERT')", 'REVOKE INSERT(withdrawn_at) ON public.withdrawn_users FROM renote_prod_workers_writer'],
      ['GRANT UPDATE(title) ON public.tasks TO renote_prod_workers_reader', /reader.*(write|privilege)/i, "SELECT has_column_privilege('renote_prod_workers_reader','public.tasks','title','UPDATE')", 'REVOKE UPDATE(title) ON public.tasks FROM renote_prod_workers_reader'],
    ]) {
      apply(breakSql);
      assert.throws(() => assertExposure(url), message);
      assert.equal(psql(inspect), 't', 'assert must not silently harden the candidate');
      apply(repair);
      assertExposure(url);
    }
  } finally {
    psql('DROP TABLE IF EXISTS public.upgrade_fixture');
    rmSync(dir, { recursive: true, force: true });
  }
});
