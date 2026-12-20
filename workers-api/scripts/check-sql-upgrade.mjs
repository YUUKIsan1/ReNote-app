#!/usr/bin/env node
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { run, loadSchema, harden, assertSecurity, applyCandidateSql, normalizedDump, productionChain } from './security-db.mjs';
import { requireDisposableDb } from './disposable-db.mjs';
import { sqlRoot } from './schema-source.mjs';
const repo = path.resolve(sqlRoot, '../..');
const gitAt = root => (...args) => run('git', args, { cwd: root });
const git = gitAt(repo);
function compareDumps(left, right, label) {
  const a = normalizedDump(left), b = normalizedDump(right);
  if (a === b) return true;
  // Only disposable loopback DBs reach normalizedDump. No rows, URLs,
  // role passwords or environment variables are included in schema-only dumps.
  if (process.env.SQL_SCHEMA_DIAGNOSTICS_DIR) {
    mkdirSync(process.env.SQL_SCHEMA_DIAGNOSTICS_DIR, { recursive: true });
    writeFileSync(path.join(process.env.SQL_SCHEMA_DIAGNOSTICS_DIR, `${label}-sql.sql`), a);
    writeFileSync(path.join(process.env.SQL_SCHEMA_DIAGNOSTICS_DIR, `${label}-reference.sql`), b);
  }
  return false;
}

export function checkUpgrade(base, url, comparisonSqlUrl, { repositoryRoot = repo } = {}) {
  const git = gitAt(repositoryRoot);
  const show = (base, name) => git('show', `${base}:${name}`);
  const headSql = path.join(repositoryRoot, 'workers-api/sql');
  requireDisposableDb(url);
  if (!comparisonSqlUrl) throw new Error('A fresh HEAD SQL reference database is required');
  requireDisposableDb(comparisonSqlUrl);
  const dir = mkdtempSync(path.join(tmpdir(), 'renote-base-sql-'));
  try {
    const names = git('ls-tree', '-r', '--name-only', base, 'workers-api/sql').trim().split('\n').filter(Boolean);
    if (!names.includes('workers-api/sql/schema/baseline.sql')) {
      throw new Error('BASE must contain workers-api/sql/schema/baseline.sql');
    }
    for (const name of names) {
      const destination = path.join(dir, name.slice('workers-api/sql/'.length));
      mkdirSync(path.dirname(destination), { recursive: true });
      writeFileSync(destination, show(base, name));
    }
    const changed = git('diff', '--name-only', '--no-renames', '--diff-filter=AM', base, 'HEAD', '--', 'workers-api/sql').trim().split('\n').filter(Boolean);
    const deleted = git('diff', '--name-only', '--no-renames', '--diff-filter=D', base, 'HEAD', '--', 'workers-api/sql').trim();
    if (deleted) throw new Error('Do not delete historical SQL from the upgrade path');
    const candidates = changed.filter(n => /^workers-api\/sql\/[^/]+\.sql$/.test(n)).map(n => path.basename(n));
    const order = productionChain(headSql);
    // Moving an existing SQL file into the authoritative fresh chain is also
    // an upgrade step, even when that file itself did not change in this PR.
    const baseChain = productionChain(dir);
    for (const name of order) if (!baseChain.includes(name) && !candidates.includes(name)) candidates.push(name);
    const ordered = [...order.filter(n => candidates.includes(n)), ...candidates.filter(n => !order.includes(n) && n.endsWith('-production.sql')).sort()];
    if (changed.some(n => /\/(?:schema|functions)\//.test(n)) && !ordered.length) {
      throw new Error('Schema/function changes require an existing-DB production SQL change');
    }
    // Build and audit the fresh HEAD independently before comparing the
    // upgraded BASE. All git preflight failures above leave both DBs alone.
    harden(comparisonSqlUrl, headSql);
    assertSecurity(comparisonSqlUrl, headSql);
    loadSchema(url, dir);
    harden(url, dir);
    applyCandidateSql(url, headSql, ordered);
    // No hardening after candidates: an unsafe RLS/GRANT diff must fail here.
    assertSecurity(url, headSql);
    if (!compareDumps(url, comparisonSqlUrl, 'upgrade')) {
      throw new Error('BASE upgrade catalog differs from fresh HEAD SQL (missing or incompatible production DDL)');
    }
    console.log(`[sql-upgrade] BASE -> candidate passed (${ordered.length} changed production SQL files)`);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const base = git('merge-base', process.env.SECURITY_BASE_REF ?? `origin/${process.env.GITHUB_BASE_REF ?? 'main'}`, 'HEAD').trim();
    checkUpgrade(base, process.env.SECURITY_UPGRADE_DATABASE_URL, process.env.SECURITY_SCHEMA_DATABASE_URL);
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
