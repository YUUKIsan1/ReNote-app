import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { requireDisposableDb } from './disposable-db.mjs';
import { sqlRoot, baselineSql, functionSql, productionChain } from './schema-source.mjs';

export function run(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, ...options });
  if (result.error || result.status !== 0) {
    // Do not include args (which can contain a DB URL) or arbitrary exception text.
    throw new Error(`${command} failed\n${result.stderr ?? ''}`);
  }
  return result.stdout;
}
export function sql(url, input) {
  requireDisposableDb(url);
  return run('psql', [url, '-X', '-q', '-v', 'ON_ERROR_STOP=1'], { input });
}
export function loadSchema(url, root = sqlRoot) {
  // Fail before any DDL if a caller accidentally reuses a populated fixture.
  sql(url, `DO $$ BEGIN
    IF EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN ('r','p','v','m','S','f'))
      OR EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public') THEN
      RAISE EXCEPTION 'SQL baseline requires an empty public schema';
    END IF;
  END $$;`);
  sql(url, baselineSql(root) + '\n' + functionSql(root));
}
export function applyCandidateSql(url, root, files) {
  requireDisposableDb(url);
  for (const name of files) {
    if (!/^[a-z0-9-]+\.sql$/.test(name)) throw new Error('Invalid candidate SQL filename');
    sql(url, readFileSync(path.join(root, name), 'utf8'));
  }
}
export function assertExposure(url) {
  sql(url, readFileSync(path.join(sqlRoot, 'ci/security-exposure-check.sql'), 'utf8'));
}
export function harden(url, root = sqlRoot) {
  requireDisposableDb(url);
  const repo = path.resolve(sqlRoot, '../..');
  run('bash', [path.join(repo, 'bin/check-security-db')], {
    env: { ...process.env, SECURITY_CHECK_DATABASE_URL: url, SECURITY_CHECK_SQL_DIR: root, SECURITY_CHECK_MODE: 'harden' },
  });
}
export function assertSecurity(url, root = sqlRoot) {
  requireDisposableDb(url);
  run('bash', [path.resolve(sqlRoot, '../../bin/check-security-db')], {
    env: { ...process.env, SECURITY_CHECK_DATABASE_URL: url, SECURITY_CHECK_SQL_DIR: root, SECURITY_CHECK_MODE: 'assert' },
  });
}
export function normalizeDump(dump) {
  return dump.split('\n').filter(l => !/^\\(?:un)?restrict\b/.test(l)
    && !/^-- (?:Dumped|Started|Completed)/.test(l))
    // CI pg_dump emits a per-database column version. Independently built SQL
    // databases may differ in these identifiers; preserve column names and
    // DDL, normalizing only that numeric bookkeeping value.
    .map(l => l.replace(/^(ALTER TABLE ONLY public\.[a-z_][a-z0-9_]* ALTER COLUMN (?:[a-z_][a-z0-9_]*|"(?:[^"]|"")+") SET \(pg_attver=)\d+(\);)$/, '$1<internal>$2')).join('\n');
}
export function normalizedDump(url) {
  requireDisposableDb(url);
  return normalizeDump(run('pg_dump', [url, '--schema-only', '--no-owner']));
}
export { productionChain };
