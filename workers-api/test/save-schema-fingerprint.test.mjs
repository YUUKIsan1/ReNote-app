import assert from 'node:assert/strict';
import test from 'node:test';
import { assertMajor, csvMajor, parseExpectedMajor, saveFingerprint } from '../scripts/save-schema-fingerprint.mjs';

test('expected PostgreSQL major is explicit and numeric', () => {
  assert.equal(parseExpectedMajor('16'), 16);
  assert.equal(parseExpectedMajor('17'), 17);
  for (const value of [undefined, '', '17.2', 'latest', '7', '170', ' 1 7 ']) {
    assert.throws(() => parseExpectedMajor(value), /SQL_FINGERPRINT_EXPECTED_PG_MAJOR/);
  }
});

test('a reference built on another major is rejected', () => {
  assert.equal(assertMajor(17, 17), 17);
  assert.throws(() => assertMajor(17, 16), /expected 17, server is 16/);
  assert.throws(() => assertMajor(16, NaN), /mismatch/);
});

test('the CSV environment row is the major written into the artifact', () => {
  const csv = 'BEGIN\nSET\nkind,name,fingerprint,definition\n'
    + 'environment,postgresql_major,cf42a5219f7c7069cb5a15990a780f7a,"{""major"": 17}"\nCOMMIT\n';
  assert.equal(csvMajor(csv), 17);
  assert.ok(Number.isNaN(csvMajor('kind,name,fingerprint,definition\n')));
});

test('non-disposable URLs are refused before psql runs', () => {
  for (const url of [undefined, 'postgres://postgres@db.example.com/postgres', 'postgres://localhost/production']) {
    assert.throws(() => saveFingerprint(url, '/tmp/never-written.csv', '17'), /disposable|dedicated/);
  }
});
