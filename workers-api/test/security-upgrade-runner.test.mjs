import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, appendFileSync, existsSync, rmSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { requireDisposableDb } from '../scripts/disposable-db.mjs';
import { run, sql, loadSchema, assertSecurity, normalizedDump } from '../scripts/security-db.mjs';
import { checkUpgrade } from '../scripts/check-sql-upgrade.mjs';

const control = process.env.SECURITY_UPGRADE_TEST_DATABASE_URL;
if (control) requireDisposableDb(control);
const repo = fileURLToPath(new URL('../../', import.meta.url));
const git = (cwd, ...args) => run('git', args, { cwd }).trim();
const unusedUrls = ['schema', 'upgrade'].map(n => `postgres://postgres@127.0.0.1:1/renote_${n}_release_fixture`);

test('full and abbreviated Git refs without a baseline both fail closed', () => {
  const root = candidateRepo();
  try {
    unlinkSync(path.join(root, 'workers-api/sql/schema/baseline.sql'));
    commit(root, 'unknown BASE without baseline fixture');
    const base = git(root, 'rev-parse', 'HEAD');
    const abbreviated = git(root, 'rev-parse', '--short=8', 'HEAD');
    for (const ref of [base, abbreviated]) {
      assert.throws(() => checkUpgrade(ref, unusedUrls[1], unusedUrls[0], { repositoryRoot: root }), /BASE must contain.*baseline/);
    }
  } finally { removeCandidateRepo(root); }
});
function withFreshDbs(callback) {
  requireDisposableDb(control);
  const suffix = crypto.randomUUID().replaceAll('-', '');
  const names = ['schema', 'upgrade'].map(n => `renote_${n}_${suffix}`);
  const urls = names.map(n => { const u = new URL(control); u.pathname = '/' + n; return u.href; });
  try {
    for (const name of names) sql(control, `CREATE DATABASE ${name}`);
    return callback(...urls);
  } finally {
    for (const name of names) sql(control, `DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  }
}
// Node's maxRetries repeats only the final rmdir. A child left behind needs a new walk.
function removeCandidateRepo(root, remove = rmSync) {
  const options = { recursive: true, force: true, maxRetries: 2, retryDelay: 20 };
  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      remove(root, options);
      return;
    } catch (err) {
      if (err?.code !== 'ENOTEMPTY' || attempt === 4) throw err;
    }
  }
}

test('candidate repo cleanup walks again after ENOTEMPTY', () => {
  const errors = ['ENOTEMPTY', 'ENOTEMPTY'];
  const calls = [];
  removeCandidateRepo('/tmp/renote-upgrade-git-example', (target, options) => {
    calls.push({ target, options });
    const code = errors.shift();
    if (code) throw Object.assign(new Error(code), { code });
  });
  assert.equal(calls.length, 3);
  assert.equal(calls[0].target, '/tmp/renote-upgrade-git-example');
  assert.deepEqual(calls[0].options, { recursive: true, force: true, maxRetries: 2, retryDelay: 20 });
});

test('candidate repo cleanup leaves other removal errors in place', () => {
  assert.throws(() => removeCandidateRepo('/tmp/renote-upgrade-git-example', () => {
    throw Object.assign(new Error('EACCES'), { code: 'EACCES' });
  }), (err) => err?.code === 'EACCES');
});

test('candidate repo cleanup removes a directory that still has files', () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'renote-upgrade-rm-'));
  const nested = path.join(directory, 'nested');
  mkdirSync(nested);
  writeFileSync(path.join(nested, 'file'), 'x');
  removeCandidateRepo(directory);
  assert.equal(existsSync(directory), false);
});

function candidateRepo() {
  const directory = mkdtempSync(path.join(tmpdir(), 'renote-upgrade-git-'));
  // Keep git from packing or scheduling maintenance after the fixture commit returns.
  run('git', ['clone', '--shared', '--quiet', '-c', 'gc.auto=0', '-c', 'maintenance.auto=false', repo, directory]);
  git(directory, 'config', 'user.email', 'fixture@example.invalid');
  git(directory, 'config', 'user.name', 'SQL upgrade fixture');
  return directory;
}

test('candidate repo does not schedule automatic git maintenance', () => {
  const root = candidateRepo();
  try {
    assert.equal(git(root, 'config', '--get', 'gc.auto'), '0');
    assert.equal(git(root, 'config', '--get', '--bool', 'maintenance.auto'), 'false');
  } finally { removeCandidateRepo(root); }
});
function commit(root, message) {
  git(root, 'add', 'workers-api/sql');
  git(root, 'commit', '--quiet', '-m', message);
}
function inspect(url, query) {
  requireDisposableDb(url);
  return run('psql', [url, '-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-c', query]).trim();
}

// Drive the real selection, materialization, assertion and fresh-HEAD parity
// runner. These are disposable databases; no application server is involved.
test('full upgrade runner rejects unsafe candidate SQL (SQL BASE)', { skip: !control }, () => {
  const root = candidateRepo();
  const headSql = path.join(root, 'workers-api/sql');
  const base = git(root, 'rev-parse', 'HEAD');
  const file = path.join(headSql, 'fixture-check-production.sql');
  try {
    const cases = [
      ['SELECT 1;', null],
      ['ALTER TABLE public.tasks DISABLE ROW LEVEL SECURITY;', /public.tasks does not have RLS enabled/, "SELECT NOT relrowsecurity FROM pg_class WHERE oid='public.tasks'::regclass"],
      ['GRANT SELECT ON public.tasks TO anon;', /anon keeps privileges on public.tasks/, "SELECT has_table_privilege('anon','public.tasks','SELECT')"],
      ['GRANT UPDATE(title) ON public.tasks TO renote_prod_workers_reader;', /reader.*(write|privilege)/i, "SELECT has_column_privilege('renote_prod_workers_reader','public.tasks','title','UPDATE')"],
      ['GRANT INSERT ON public.withdrawn_users TO renote_prod_workers_writer;', /writer must not INSERT public\.withdrawn_users at table level/, "SELECT has_table_privilege('renote_prod_workers_writer','public.withdrawn_users','INSERT')"],
      ['GRANT INSERT(withdrawn_at) ON public.withdrawn_users TO renote_prod_workers_writer;', /writer must not INSERT public\.withdrawn_users\.withdrawn_at/, "SELECT has_column_privilege('renote_prod_workers_writer','public.withdrawn_users','withdrawn_at','INSERT')"],
      ['ALTER TABLE public.tasks DISABLE ROW LEVEL SECURITY; ALTER TABLE public.tasks ENABLE ROW LEVEL SECURITY;', null],
    ];
    for (const [candidate, expectedError, remainsBroken] of cases) {
      writeFileSync(file, candidate);
      commit(root, 'candidate fixture');
      withFreshDbs((fresh, upgrade) => {
        loadSchema(fresh, headSql);
        const execute = () => checkUpgrade(base, upgrade, fresh, { repositoryRoot: root });
        if (expectedError) {
          assert.throws(execute, expectedError);
          assert.equal(inspect(upgrade, remainsBroken), 't', 'runner must not re-harden the bad candidate');
        } else { execute(); }
      });
    }
    // A no-op production file cannot hide a missing existing-database DDL.
    writeFileSync(file, 'SELECT 1;');
    appendFileSync(path.join(headSql, 'schema/baseline.sql'), '\nALTER TABLE public.tasks ADD COLUMN fixture_missing text;\n');
    commit(root, 'missing existing-DB DDL');
    withFreshDbs((fresh, upgrade) => {
      loadSchema(fresh, headSql);
      assert.throws(() => checkUpgrade(base, upgrade, fresh, { repositoryRoot: root }), /BASE upgrade catalog differs/);
    });

    const checkpoint = git(root, 'rev-parse', 'HEAD');
    for (const kind of ['delete', 'schema', 'function']) {
      // Only this throwaway clone is reset between independent candidates.
      git(root, 'reset', '--hard', checkpoint);
      if (kind === 'delete') unlinkSync(file);
      if (kind === 'schema') appendFileSync(path.join(headSql, 'schema/baseline.sql'), '\nALTER TABLE public.tasks ADD COLUMN fixture_no_production text;\n');
      if (kind === 'function') writeFileSync(path.join(headSql, 'functions/fixture.sql'), 'CREATE FUNCTION public.fixture() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$;');
      commit(root, 'invalid candidate preflight');
      withFreshDbs((fresh, upgrade) => {
        const before = [normalizedDump(fresh), normalizedDump(upgrade)];
        assert.throws(() => checkUpgrade(checkpoint, upgrade, fresh, { repositoryRoot: root }),
          kind === 'delete' ? /Do not delete historical SQL/ : /Schema\/function changes require/);
        assert.deepEqual([normalizedDump(fresh), normalizedDump(upgrade)], before, 'preflight failures must not mutate either DB');
      });
    }
  } finally { removeCandidateRepo(root); }
});

test('BASE without a SQL baseline is rejected before either database changes', { skip: !control }, () => {
  const root = candidateRepo();
  try {
    const baseline = path.join(root, 'workers-api/sql/schema/baseline.sql');
    const original = readFileSync(baseline, 'utf8');
    unlinkSync(baseline);
    commit(root, 'fixture BASE without baseline');
    const base = git(root, 'rev-parse', 'HEAD');
    writeFileSync(baseline, original);
    commit(root, 'restore candidate baseline');
    withFreshDbs((fresh, upgrade) => {
      for (const url of [fresh, upgrade]) sql(url, 'CREATE TABLE public.untouched (id integer); INSERT INTO public.untouched VALUES (42);');
      const before = [normalizedDump(fresh), normalizedDump(upgrade)];
      assert.throws(() => checkUpgrade(base, upgrade, fresh, { repositoryRoot: root }), /BASE must contain.*baseline/);
      assert.deepEqual([normalizedDump(fresh), normalizedDump(upgrade)], before);
      for (const url of [fresh, upgrade]) assert.equal(inspect(url, 'SELECT id FROM public.untouched'), '42');
    });
  } finally { removeCandidateRepo(root); }
});
