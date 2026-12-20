import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  PRODUCTION_READER_ROLE, READER_ROLE, REQUIRED_READER_TABLES, readerAuditErrorMessage,
  runReaderDatabaseAudit, validateReaderDatabaseUrl,
} from "../scripts/reader-db-audit.mjs";

class SafePool {
  static calls = [];
  constructor(options) { SafePool.calls.push(options); }
  async query(sql) {
    if (sql.includes("FROM pg_roles")) return { rows: [{ rolname: READER_ROLE, rolsuper: false, rolcreatedb: false, rolcreaterole: false, rolinherit: false, rolreplication: false, rolbypassrls: false }] };
    if (sql.includes(" AS can_purge")) return { rows: [{ can_purge: false, maintenance_member: false }] };
    if (sql.includes("can_select")) return { rows: [{ can_select: true, can_write: false }] };
    if (sql.includes(" AS allowed")) return { rows: [{ allowed: false }] };
    throw new Error("unexpected query");
  }
  async end() {}
}

test("reader audit rejects direct purge execution and maintenance role membership",async()=>{
 for(const unsafe of [{can_purge:true,maintenance_member:false},{can_purge:false,maintenance_member:true}]){
  class MaintenancePool extends SafePool {async query(sql){return sql.includes(" AS can_purge")?{rows:[unsafe]}:super.query(sql);}}
  await assert.rejects(runReaderDatabaseAudit({connectionString:`postgres://${READER_ROLE}:fixture@db.example/postgres`,PoolImpl:MaintenancePool}),/audit maintenance privilege/);
 }
});

test("reader audit accepts a SELECT-only dedicated role", async () => {
  SafePool.calls = [];
  const secret = `postgres://${READER_ROLE}:secret@db.example/postgres`;
  assert.equal(await runReaderDatabaseAudit({ connectionString: secret, PoolImpl: SafePool }), "reader_database_ready");
  assert.equal(SafePool.calls[0].connectionString, secret);
});

test("reader audit rejects missing SELECT, forbidden writes, and CREATE", async () => {
  for (const row of [{ can_select: false, can_write: false }, { can_select: true, can_write: true }]) {
    class UnsafePool extends SafePool {
      async query(sql) { return sql.includes("can_select") ? { rows: [row] } : super.query(sql); }
    }
    await assert.rejects(runReaderDatabaseAudit({ connectionString: `postgres://${READER_ROLE}:secret@db.example/postgres`, PoolImpl: UnsafePool }), /reader database audit:/);
  }
  class CreatePool extends SafePool {
    async query(sql) { return sql.includes(" AS allowed") ? { rows: [{ allowed: true }] } : super.query(sql); }
  }
  await assert.rejects(
    runReaderDatabaseAudit({ connectionString: `postgres://${READER_ROLE}:secret@db.example/postgres`, PoolImpl: CreatePool }),
    /forbidden CREATE privilege is present/,
  );
});

test("reader audit rejects unsafe role attributes and closes the pool", async () => {
  let ended = false;
  class UnsafePool extends SafePool {
    async query(sql) {
      if (sql.includes("FROM pg_roles")) return { rows: [{ rolname: READER_ROLE, rolsuper: true }] };
      return super.query(sql);
    }
    async end() { ended = true; }
  }
  await assert.rejects(
    runReaderDatabaseAudit({ connectionString: `postgres://${READER_ROLE}:secret@db.example/postgres`, PoolImpl: UnsafePool }),
    /unsafe role attributes/,
  );
  assert.equal(ended, true);
});

test("reader URL accepts only the dedicated direct or Supabase pooler login", () => {
  const pooled = `postgresql://${READER_ROLE}.abcdefghijklmnopqrst:secret@test.pooler.supabase.com:6543/postgres`;
  assert.equal(validateReaderDatabaseUrl(pooled), pooled);
  for (const value of [undefined, "invalid", "https://db.example", "postgres://postgres:secret@db.example/postgres"]) {
    assert.throws(() => validateReaderDatabaseUrl(value), (error) => {
      assert.doesNotMatch(error.message, /secret|db\.example/);
      return true;
    });
  }
  for (const unsafe of [
    `postgresql://${READER_ROLE}.evil:secret@test.pooler.supabase.com:6543/postgres`,
    `postgresql://${READER_ROLE}.abcdefghijklmnopqrs:secret@test.pooler.supabase.com:6543/postgres`,
    `postgresql://${READER_ROLE}.abcdefghijklmnopqrstX:secret@test.pooler.supabase.com:6543/postgres`,
    `postgresql://${READER_ROLE}.abcdefghijklmnopqrst:secret@db.example:6543/postgres`,
    "postgresql://postgres.abcdefghijklmnopqrst:secret@test.pooler.supabase.com:6543/postgres",
    "postgresql://renote_workers_reader.abcdefghijklmnopqrst:secret@test.pooler.supabase.com:6543/postgres",
    "postgres://renote_workers_reader:secret@db.example/postgres",
  ]) {
    assert.throws(() => validateReaderDatabaseUrl(unsafe), (error) => {
      assert.match(error.message, new RegExp(READER_ROLE));
      assert.doesNotMatch(error.message, /secret|abcdefghijklmnopqrst|db\.example|pooler/);
      return true;
    });
  }
  assert.equal(readerAuditErrorMessage(new Error("connect secret@db.example failed")), "reader database audit failed");
});

test("reader audit accepts a pooler URL when current_user is the dedicated role", async () => {
  SafePool.calls = [];
  const pooled = `postgresql://${READER_ROLE}.abcdefghijklmnopqrst:secret@test.pooler.supabase.com:6543/postgres`;
  assert.equal(await runReaderDatabaseAudit({ connectionString: pooled, PoolImpl: SafePool }), "reader_database_ready");
  assert.equal(SafePool.calls[0].connectionString, pooled);
});

test("reader audit accepts the production role only when explicitly selected", async () => {
  class ProductionPool extends SafePool {
    async query(sql) {
      if (sql.includes("FROM pg_roles")) return { rows: [{ rolname: PRODUCTION_READER_ROLE, rolsuper: false, rolcreatedb: false, rolcreaterole: false, rolinherit: false, rolreplication: false, rolbypassrls: false }] };
      return super.query(sql);
    }
  }
  const pooled = `postgresql://${PRODUCTION_READER_ROLE}.abcdefghijklmnopqrst:secret@test.pooler.supabase.com:6543/postgres`;
  assert.equal(await runReaderDatabaseAudit({ connectionString: pooled, expectedRole: PRODUCTION_READER_ROLE, PoolImpl: ProductionPool }), "reader_database_ready");
  assert.throws(() => validateReaderDatabaseUrl(pooled), new RegExp(READER_ROLE));
});

test("reader audit still requires current_user to match the dedicated role after a pooler URL", async () => {
  const pooled = `postgresql://${READER_ROLE}.abcdefghijklmnopqrst:secret@test.pooler.supabase.com:6543/postgres`;
  for (const rolname of ["postgres", `${READER_ROLE}.abcdefghijklmnopqrst`]) {
    class MismatchedPool extends SafePool {
      async query(sql) {
        if (sql.includes("FROM pg_roles")) {
          return { rows: [{ rolname, rolsuper: false, rolcreatedb: false, rolcreaterole: false, rolinherit: false, rolreplication: false, rolbypassrls: false }] };
        }
        return super.query(sql);
      }
    }
    await assert.rejects(
      runReaderDatabaseAudit({ connectionString: pooled, PoolImpl: MismatchedPool }),
      /unsafe role attributes/,
    );
  }
});

test("staging reader SQL stays locked to the audited SELECT surface", async () => {
  const sql = await readFile(new URL("../sql/grant-reader.sql", import.meta.url), "utf8");
  const block = sql.match(new RegExp(`GRANT SELECT ON TABLE\\s+([\\s\\S]*?)\\s+TO ${READER_ROLE};`))?.[1];
  assert.ok(block);
  const tables = block.split(",").map((part) => part.trim()).filter(Boolean);
  assert.deepEqual([...tables].sort(), [...REQUIRED_READER_TABLES].sort());
  assert.doesNotMatch(sql, /GRANT (?:INSERT|UPDATE|DELETE|TRUNCATE|CREATE)/);
  assert.equal(READER_ROLE, "workers_reader");
  assert.doesNotMatch(sql.replace(/--[^\n]*/g, ""), /renote_workers_reader/);
});
