import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
export const sqlRoot = fileURLToPath(new URL('../sql/', import.meta.url));
export function baselineSql(root = sqlRoot) {
  return readFileSync(path.join(root, 'schema/baseline.sql'), 'utf8');
}
export function functionSql(root = sqlRoot) {
  return readdirSync(path.join(root, 'functions')).filter(n => n.endsWith('.sql')).sort()
    .map(n => readFileSync(path.join(root, 'functions', n), 'utf8')).join('\n');
}
export function productionChain(root = sqlRoot) {
  const chain = readFileSync(path.join(root, 'ci/production-chain.txt'), 'utf8').split(/\r?\n/)
    .map(l => l.trim()).filter(l => l && !l.startsWith('#'));
  if (new Set(chain).size !== chain.length || chain.some(n => !/^[a-z0-9-]+\.sql$/.test(n))) {
    throw new Error('Invalid production SQL chain');
  }
  return chain;
}
// Shared structural authority. Each authz test applies its own real role/policy
// SQL; pre-hardening the shared fixture would silently change those boundaries.
export function authzSchemaSql() {
  const idempotency = readFileSync(path.join(sqlRoot, 'create-idempotency-keys-production.sql'), 'utf8');
  const create = idempotency.match(/CREATE TABLE IF NOT EXISTS public\.idempotency_keys \([\s\S]*?\n\);/);
  if (!create) throw new Error('Cannot read idempotency table DDL from its production SQL');
  return baselineSql() + '\n' + create[0];
}
