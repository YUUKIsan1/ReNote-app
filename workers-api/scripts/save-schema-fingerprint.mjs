// Save the read-only catalog fingerprint of a disposable reference DB as CSV.
// The PostgreSQL major is an explicit input: production/STG and CI references
// must be compared on the same major (pg_get_*def output and default ACLs such
// as PG17 MAINTAIN differ between majors). No production URL is accepted.
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { requireDisposableDb } from './disposable-db.mjs';
import { run } from './security-db.mjs';

export const fingerprintSql = fileURLToPath(new URL('../sql/ci/schema-fingerprint.sql', import.meta.url));

export function parseExpectedMajor(value) {
  if (typeof value !== 'string' || !/^[1-9][0-9]$/.test(value.trim())) {
    throw new Error('SQL_FINGERPRINT_EXPECTED_PG_MAJOR must be a two-digit PostgreSQL major (e.g. 16 or 17)');
  }
  return Number(value.trim());
}

export function assertMajor(expected, actual) {
  if (!Number.isInteger(actual) || actual !== expected) {
    throw new Error(`PostgreSQL major mismatch: expected ${expected}, server is ${actual}. Rebuild the reference on the target major.`);
  }
  return actual;
}

// Full server_version and psql client version are logged (CI log) so the
// owner can record CI and production minors side by side (). The CSV
// itself keeps only the major, unchanged from schema-fingerprint.sql.
export function serverInfo(url) {
  requireDisposableDb(url);
  const out = run('psql', [url, '-X', '-qAt', '-F', '|', '-v', 'ON_ERROR_STOP=1', '-c',
    "SELECT current_setting('server_version_num')::integer / 10000, current_setting('server_version')"]).trim();
  const [major, version] = out.split('|');
  return { major: Number(major), version: (version ?? '').trim() };
}

export function serverMajor(url) {
  return serverInfo(url).major;
}

export function clientVersion() {
  return run('psql', ['--version']).trim();
}

// The environment row is part of the fingerprint itself; re-check it so a
// CSV can never be labelled with a different major than it was built on.
export function csvMajor(csv) {
  const line = csv.split('\n').find(l => l.startsWith('environment,postgresql_major,'));
  const match = line?.match(/""major"": ?([0-9]+)/);
  return match ? Number(match[1]) : NaN;
}

export function saveFingerprint(url, output, expectedValue) {
  requireDisposableDb(url);
  if (!output) throw new Error('Usage: bin/save-schema-fingerprint <output.csv>');
  const expected = parseExpectedMajor(expectedValue);
  const server = serverInfo(url);
  assertMajor(expected, server.major);
  const csv = run('psql', [url, '-X', '--csv', '-v', 'ON_ERROR_STOP=1', '-f', fingerprintSql]);
  assertMajor(expected, csvMajor(csv));
  writeFileSync(output, csv);
  const rows = csv.split('\n').filter(l => l && !['BEGIN', 'SET', 'COMMIT', 'kind,name,fingerprint,definition'].includes(l)).length;
  return { major: expected, rows, serverVersion: server.version, client: clientVersion() };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const url = process.env.SQL_FINGERPRINT_DATABASE_URL;
  const output = process.argv[2];
  try {
    const { major, rows, serverVersion, client } = saveFingerprint(url, output, process.env.SQL_FINGERPRINT_EXPECTED_PG_MAJOR);
    console.log(`[schema-fingerprint] PostgreSQL ${major}: wrote ${output} (~${rows} lines)`);
    console.log(`[schema-fingerprint] server_version=${serverVersion}; client=${client}`);
  } catch (error) {
    // Never echo the URL; the messages above only contain majors and usage.
    console.error(`[schema-fingerprint] ${error.message}`);
    process.exit(1);
  }
}
