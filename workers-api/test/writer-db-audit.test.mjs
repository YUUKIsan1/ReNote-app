import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  CONDITIONAL_COLUMN_PRIVILEGES,
  PRODUCTION_WRITER_ROLE,
  REQUIRED_COLUMN_PRIVILEGES,
  REQUIRED_SEQUENCES,
  REQUIRED_TABLE_PRIVILEGES,
  REQUIRED_TABLES,
  STAGING_WRITER_ROLE,
  resolveWriterRole,
  runWriterDatabaseAudit,
  validateWriterDatabaseUrl,
  writerAuditErrorMessage,
} from "../scripts/writer-db-audit.mjs";

function identifiers(block) {
  return block.split(",").map((part) => part.trim()).filter(Boolean);
}

function columnGrant(sql, privilege, table) {
  for (const match of sql.matchAll(new RegExp(`GRANT ${privilege} \\(([\\s\\S]*?)\\)\\s+ON TABLE ([^;]+?)\\s+TO `, "g"))) {
    if (identifiers(match[2]).includes(table)) return identifiers(match[1]);
  }
  return null;
}

class SafePool {
  static calls = [];
  constructor(options) { SafePool.calls.push(options); }
  async query(sql) {
    if (sql.includes("FROM pg_roles")) return { rows: [{ rolname: "renote_workers_writer", rolsuper: false, rolcreatedb: false, rolcreaterole: false, rolinherit: false, rolreplication: false, rolbypassrls: false }] };
    if (sql.includes(" AS can_purge")) return { rows: [{ can_purge: false, maintenance_member: false }] };
    if (sql.includes("to_regclass")) return { rows: [{ present: true }] };
    if (sql.includes(" AS forbidden")) return { rows: [{ forbidden: false }] };
    if (sql.includes(" AS allowed")) return { rows: [{ allowed: !sql.includes("has_schema_privilege") }] };
    throw new Error("unexpected query");
  }
  async end() {}
}

test("writer audit rejects direct purge execution and maintenance role membership",async()=>{
 for(const unsafe of [{can_purge:true,maintenance_member:false},{can_purge:false,maintenance_member:true}]){
  class MaintenancePool extends SafePool {async query(sql,params){return sql.includes(" AS can_purge")?{rows:[unsafe]}:super.query(sql,params);}}
  await assert.rejects(runWriterDatabaseAudit({connectionString:"postgres://renote_workers_writer:fixture@db.example/postgres",PoolImpl:MaintenancePool}),/audit maintenance privilege/);
 }
});

test("writer database audit accepts the least-privilege role without exposing its URL", async () => {
  SafePool.calls = [];
  const secret = "postgres://renote_workers_writer:secret@db.example/postgres";
  assert.equal(await runWriterDatabaseAudit({ connectionString: secret, PoolImpl: SafePool }), "writer_database_ready");
  assert.equal(SafePool.calls[0].connectionString, secret);
});

test("writer database audit rejects unsafe role attributes and closes the pool", async () => {
  let ended = false;
  class UnsafePool extends SafePool {
    async query(sql) {
      if (sql.includes("FROM pg_roles")) return { rows: [{ rolname: "renote_workers_writer", rolsuper: true }] };
      return super.query(sql);
    }
    async end() { ended = true; }
  }
  await assert.rejects(runWriterDatabaseAudit({ connectionString: "postgres://renote_workers_writer:secret@db.example/postgres", PoolImpl: UnsafePool }), /unsafe role attributes/);
  assert.equal(ended, true);
});

test("writer database audit rejects a missing required column grant", async () => {
  class MissingGrantPool extends SafePool {
    async query(sql, params) {
      if (sql.includes("has_column_privilege") && params[0] === "public.tasks" && params[1] === "status" && params[2] === "UPDATE") {
        return { rows: [{ allowed: false }] };
      }
      return super.query(sql, params);
    }
  }
  await assert.rejects(
    runWriterDatabaseAudit({ connectionString: "postgres://renote_workers_writer:secret@db.example/postgres", PoolImpl: MissingGrantPool }),
    /required privilege is missing/,
  );
});

test("writer database audit requires SELECT on Google Calendar upsert columns", async () => {
  class MissingGoogleCalendarUpsertGrantPool extends SafePool {
    async query(sql, params) {
      if (sql.includes("has_column_privilege") && params[0] === "public.google_calendar_connections" && params[1] === "google_account_email" && params[2] === "SELECT") {
        return { rows: [{ allowed: false }] };
      }
      return super.query(sql, params);
    }
  }
  await assert.rejects(
    runWriterDatabaseAudit({ connectionString: "postgres://renote_workers_writer:secret@db.example/postgres", PoolImpl: MissingGoogleCalendarUpsertGrantPool }),
    /required privilege is missing/,
  );
});

test("writer database audit rejects a forbidden table grant", async () => {
  class ExcessGrantPool extends SafePool {
    async query(sql, params) {
      if (sql.includes(" AS forbidden") && params[0] === "public.tasks") return { rows: [{ forbidden: true }] };
      return super.query(sql, params);
    }
  }
  await assert.rejects(
    runWriterDatabaseAudit({ connectionString: "postgres://renote_workers_writer:secret@db.example/postgres", PoolImpl: ExcessGrantPool }),
    /forbidden privilege is present/,
  );
});

test("writer database URL requires the dedicated role and never echoes credentials", () => {
  for (const value of [undefined, "invalid", "https://db.example", "postgres://postgres:secret@db.example/postgres"]) {
    assert.throws(() => validateWriterDatabaseUrl(value), (error) => {
      assert.doesNotMatch(error.message, /secret|db\.example/);
      return true;
    });
  }
  assert.equal(writerAuditErrorMessage(new Error("connect secret@db.example failed")), "writer database audit failed");
  const tlsError = new Error("self signed certificate in certificate chain host=db.example user=renote_prod_workers_writer");
  tlsError.code = "SELF_SIGNED_CERT_IN_CHAIN";
  assert.equal(
    writerAuditErrorMessage(tlsError),
    "writer database audit: TLS certificate chain is not trusted; use the owner-local Session Pooler URL with sslmode=no-verify",
  );
  assert.doesNotMatch(writerAuditErrorMessage(tlsError), /db\.example|renote_prod_workers_writer/);
  assert.equal(
    writerAuditErrorMessage(new Error("connect failed", { cause: tlsError })),
    "writer database audit: TLS certificate chain is not trusted; use the owner-local Session Pooler URL with sslmode=no-verify",
  );
});

test("writer database URL accepts the dedicated role through a Supabase transaction pooler", () => {
  const pooled = "postgresql://renote_workers_writer.abcdefghijklmnopqrst:secret@test.pooler.supabase.com:6543/postgres";
  assert.equal(validateWriterDatabaseUrl(pooled), pooled);
  for (const unsafe of [
    "postgresql://renote_workers_writer.evil:secret@test.pooler.supabase.com:6543/postgres",
    "postgresql://renote_workers_writer.abcdefghijklmnopqrs:secret@test.pooler.supabase.com:6543/postgres",
    "postgresql://renote_workers_writer.abcdefghijklmnopqrstX:secret@test.pooler.supabase.com:6543/postgres",
    "postgresql://renote_workers_writer.abcdefghijklmnopqrst:secret@db.example:6543/postgres",
    "postgresql://postgres.abcdefghijklmnopqrst:secret@test.pooler.supabase.com:6543/postgres",
  ]) {
    assert.throws(() => validateWriterDatabaseUrl(unsafe), (error) => {
      assert.match(error.message, /renote_workers_writer/);
      assert.doesNotMatch(error.message, /secret|abcdefghijklmnopqrst|db\.example|pooler/);
      return true;
    });
  }
});

test("writer database audit accepts a pooler URL when current_user is the dedicated role", async () => {
  SafePool.calls = [];
  const pooled = "postgresql://renote_workers_writer.abcdefghijklmnopqrst:secret@test.pooler.supabase.com:6543/postgres";
  assert.equal(await runWriterDatabaseAudit({ connectionString: pooled, PoolImpl: SafePool }), "writer_database_ready");
  assert.equal(SafePool.calls[0].connectionString, pooled);
});

test("writer database audit still requires current_user to match the dedicated role after a pooler URL", async () => {
  const pooled = "postgresql://renote_workers_writer.abcdefghijklmnopqrst:secret@test.pooler.supabase.com:6543/postgres";
  for (const rolname of ["postgres", "renote_workers_writer.abcdefghijklmnopqrst"]) {
    class MismatchedPool extends SafePool {
      async query(sql) {
        if (sql.includes("FROM pg_roles")) {
          return { rows: [{ rolname, rolsuper: false, rolcreatedb: false, rolcreaterole: false, rolinherit: false, rolreplication: false, rolbypassrls: false }] };
        }
        return super.query(sql);
      }
    }
    await assert.rejects(
      runWriterDatabaseAudit({ connectionString: pooled, PoolImpl: MismatchedPool }),
      /unsafe role attributes/,
    );
  }
});

test("writer role override accepts the production login without changing the staging default", () => {
  const previous = process.env.RENOTE_WORKERS_WRITER_ROLE;
  try {
    delete process.env.RENOTE_WORKERS_WRITER_ROLE;
    assert.equal(resolveWriterRole(), STAGING_WRITER_ROLE);
    assert.equal(resolveWriterRole(""), STAGING_WRITER_ROLE);
    assert.equal(resolveWriterRole(PRODUCTION_WRITER_ROLE), PRODUCTION_WRITER_ROLE);
    process.env.RENOTE_WORKERS_WRITER_ROLE = PRODUCTION_WRITER_ROLE;
    assert.equal(resolveWriterRole(), PRODUCTION_WRITER_ROLE);
    assert.throws(() => resolveWriterRole("workers_reader"), /RENOTE_WORKERS_WRITER_ROLE is invalid/);
    assert.throws(() => resolveWriterRole("postgres"), /RENOTE_WORKERS_WRITER_ROLE is invalid/);
    assert.equal(
      validateWriterDatabaseUrl(`postgres://${PRODUCTION_WRITER_ROLE}:secret@db.example/postgres`, PRODUCTION_WRITER_ROLE),
      `postgres://${PRODUCTION_WRITER_ROLE}:secret@db.example/postgres`,
    );
    assert.throws(
      () => validateWriterDatabaseUrl(`postgres://${STAGING_WRITER_ROLE}:secret@db.example/postgres`, PRODUCTION_WRITER_ROLE),
      /renote_prod_workers_writer/,
    );
  } finally {
    if (previous === undefined) delete process.env.RENOTE_WORKERS_WRITER_ROLE;
    else process.env.RENOTE_WORKERS_WRITER_ROLE = previous;
  }
});

test("writer database audit accepts the production role when explicitly selected", async () => {
  class ProductionPool extends SafePool {
    async query(sql) {
      if (sql.includes("FROM pg_roles")) {
        return { rows: [{ rolname: PRODUCTION_WRITER_ROLE, rolsuper: false, rolcreatedb: false, rolcreaterole: false, rolinherit: false, rolreplication: false, rolbypassrls: false }] };
      }
      return super.query(sql);
    }
  }
  const secret = `postgres://${PRODUCTION_WRITER_ROLE}:secret@db.example/postgres`;
  assert.equal(
    await runWriterDatabaseAudit({ connectionString: secret, PoolImpl: ProductionPool, expectedRole: PRODUCTION_WRITER_ROLE }),
    "writer_database_ready",
  );
});

test("writer database audit stays locked to grant-writer.sql", async () => {
  const sql = await readFile(new URL("../sql/grant-writer.sql", import.meta.url), "utf8");
  const selectTables = identifiers(sql.match(/GRANT SELECT ON TABLE\s+([\s\S]*?)\s+TO renote_workers_writer;/)[1]);
  const sequences = identifiers(sql.match(/GRANT USAGE, SELECT ON SEQUENCE\s+([\s\S]*?)\s+TO renote_workers_writer;/)[1]);

  assert.deepEqual([...selectTables].sort(), [...REQUIRED_TABLES].sort());
  assert.deepEqual([...sequences].sort(), [...REQUIRED_SEQUENCES].sort());
  const deleteTargets = [...sql.matchAll(/GRANT[^\n]*DELETE ON TABLE ([^;]+?)\s+TO /g)].flatMap((match) => identifiers(match[1]));
  for (const [name, privilege] of REQUIRED_TABLE_PRIVILEGES) {
    if (privilege === "DELETE") {
      assert.ok(deleteTargets.includes(name), `DELETE ${name}`);
      continue;
    }
    assert.match(sql, /GRANT INSERT, UPDATE, DELETE ON TABLE project_status_options/);
    assert.equal(name, "project_status_options");
  }
  for (const [name, privilege, columns] of REQUIRED_COLUMN_PRIVILEGES) {
    assert.deepEqual(columnGrant(sql, privilege, name), columns, `${name} ${privilege} columns`);
  }
});

test('writer audit rejects column-level audit reads and receipt updates',async()=>{
  for(const [table,operation] of [['audit_logs','SELECT'],['audit_logs','UPDATE'],['bot_write_receipts','UPDATE'],['audit_logs','INSERT'],['bot_write_receipts','INSERT']]){
    class ExcessColumnPool extends SafePool{
      async query(sql,params){
        if((sql.includes('has_any_column_privilege')||operation==='INSERT'&&sql.includes('has_column_privilege'))&&sql.includes(`'${operation}'`)&&params[0]===`public.${table}`) return {rows:[{forbidden:true}]};
        return super.query(sql,params);
      }
    }
    await assert.rejects(runWriterDatabaseAudit({connectionString:'postgres://renote_workers_writer:secret@db.example/postgres',PoolImpl:ExcessColumnPool}),/forbidden privilege is present/);
  }
});

test("writer audit rejects key trust mutation and bootstrap latch reset grants",async()=>{
 for(const table of ["bot_passkey_accounts","bot_passkey_credentials"]){
  class Overgranted extends SafePool{async query(sql,params){if(params?.[0]===`public.${table}` && sql.includes(" AS forbidden") && sql.includes("has_column_privilege"))return{rows:[{forbidden:true}]};if(params?.[0]===`public.${table}`&&sql.includes("has_any_column_privilege"))return{rows:[{forbidden:true}]};return super.query(sql,params);}}
  await assert.rejects(runWriterDatabaseAudit({connectionString:"postgres://renote_workers_writer:test@db.example/postgres",PoolImpl:Overgranted}),/forbidden privilege/);
 }
});


test("request completion columns are required and body, owner, and time columns stay unwritable", async () => {
  const update = CONDITIONAL_COLUMN_PRIVILEGES.find((row) => row[0] === "bot_requests" && row[1] === "UPDATE");
  assert.deepEqual(update?.[2], ["state", "cancelled_at", "completed_at", "result_id", "result_status", "result_version"]);
  const source = await readFile(new URL("../scripts/writer-db-audit.mjs", import.meta.url), "utf8");
  // owner review columns are allowed (row/actor limits live in RLS and the review trigger).
  assert.match(source, /attname NOT IN \('state','cancelled_at','completed_at','result_id','result_status','result_version','owner_review','owner_reviewed_at','owner_review_note','owner_review_operation_id'\)/);
  assert.doesNotMatch(source, /attname NOT IN \([^)]*'instruction'/);
  assert.doesNotMatch(source, /attname NOT IN \([^)]*'user_id'/);
  assert.doesNotMatch(source, /attname NOT IN \([^)]*'created_at'/);
  for (const column of ["completed_at", "result_id", "result_status", "result_version"]) {
    class MissingCompletion extends SafePool {
      async query(sql, params) {
        if (params?.[0] === "public.bot_requests" && params?.[1] === column && params?.[2] === "UPDATE") return { rows: [{ allowed: false }] };
        return super.query(sql, params);
      }
    }
    await assert.rejects(runWriterDatabaseAudit({ connectionString: "postgres://renote_workers_writer:secret@db.example/postgres", PoolImpl: MissingCompletion }), /required privilege is missing/);
  }
});

test("request foundation audit rejects immutable/outcome column grants and missing read permission", async()=>{
 for(const bad of ["immutable","read"]){
  class RequestPool extends SafePool {
   async query(sql,params){
    if(bad==="immutable" && sql.includes("FROM pg_attribute") && params?.[0]==="public.bot_requests")return {rows:[{forbidden:true}]};
    if(bad==="read" && sql.includes("has_table_privilege") && params?.[0]==="public.bot_requests" && params?.[1]==="SELECT")return {rows:[{allowed:false}]};
    return super.query(sql,params);
   }
  }
  await assert.rejects(runWriterDatabaseAudit({connectionString:"postgres://renote_workers_writer:fixture@db.example/postgres",PoolImpl:RequestPool}), /privilege/);
 }
});
