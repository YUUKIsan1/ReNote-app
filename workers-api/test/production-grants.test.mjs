import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import test from "node:test"
import {
  READER_ROLE,
  REQUIRED_READER_TABLES,
} from "../scripts/reader-db-audit.mjs"
import {
  PRODUCTION_WRITER_ROLE,
  REQUIRED_COLUMN_PRIVILEGES,
  REQUIRED_SEQUENCES,
  REQUIRED_TABLE_PRIVILEGES,
  REQUIRED_TABLES,
  STAGING_WRITER_ROLE,
} from "../scripts/writer-db-audit.mjs"

const createRolesUrl = new URL("../sql/create-production-roles.sql", import.meta.url)
const productionWriterUrl = new URL("../sql/grant-writer-production.sql", import.meta.url)
const productionReaderUrl = new URL("../sql/grant-reader-production.sql", import.meta.url)
const stagingWriterUrl = new URL("../sql/grant-writer.sql", import.meta.url)
const stagingReaderUrl = new URL("../sql/grant-reader.sql", import.meta.url)
const PRODUCTION_READER_ROLE = "renote_prod_workers_reader"

function identifiers(block) {
  return block.split(",").map((part) => part.trim()).filter(Boolean)
}

function columnGrant(sql, privilege, table) {
  for (const match of sql.matchAll(new RegExp(`GRANT ${privilege} \\(([\\s\\S]*?)\\)\\s+ON TABLE ([^;]+?)\\s+TO `, "g"))) {
    if (identifiers(match[2]).includes(table)) return identifiers(match[1])
  }
  return null
}

function stripSqlComments(sql) {
  return sql.replace(/--[^\n]*/g, "")
}

function normalizeWriterGrants(sql, role) {
  return stripSqlComments(sql)
    .replaceAll(role, "WRITER_ROLE")
    .replace(/\s+/g, " ")
    .trim()
}

function normalizeReaderGrants(sql, role) {
  return stripSqlComments(sql)
    .replaceAll(role, "READER_ROLE")
    .replace(/\s+/g, " ")
    .trim()
}

test("production role SQL creates dedicated logins without secrets or staging names", async () => {
  const sql = await readFile(createRolesUrl, "utf8")
  const executable = stripSqlComments(sql)

  assert.match(sql, /CREATE ROLE renote_prod_workers_reader/)
  assert.match(sql, /CREATE ROLE renote_prod_workers_writer/)
  assert.match(sql, /IF NOT EXISTS \(SELECT 1 FROM pg_roles WHERE rolname = 'renote_prod_workers_reader'\)/)
  assert.match(sql, /IF NOT EXISTS \(SELECT 1 FROM pg_roles WHERE rolname = 'renote_prod_workers_writer'\)/)
  assert.match(sql, /LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS/)
  assert.doesNotMatch(executable, /PASSWORD/i)
  assert.doesNotMatch(sql, /postgres:\/\//)
  assert.doesNotMatch(executable, /CREATE ROLE workers_reader|CREATE ROLE renote_workers_writer/)
  assert.doesNotMatch(sql, /[a-f0-9]{32}/i)
})

test("production writer grants match staging except the role and withdrawn_users INSERT reset", async () => {
  const [staging, production] = await Promise.all([
    readFile(stagingWriterUrl, "utf8"),
    readFile(productionWriterUrl, "utf8"),
  ])

  assert.match(production, /BEGIN;/)
  assert.match(production, /COMMIT;\s*$/)
  assert.match(production, new RegExp(`TO ${PRODUCTION_WRITER_ROLE};`))
  assert.doesNotMatch(production, new RegExp(`\\b${STAGING_WRITER_ROLE}\\b`))
  assert.doesNotMatch(production, /workers_reader|workers_task_writer/)
  assert.doesNotMatch(production, /CREATE ROLE|PASSWORD/i)
  assert.doesNotMatch(production, /GRANT ALL\b/i)
  const tombstoneReset = `REVOKE INSERT ON TABLE public.withdrawn_users FROM ${PRODUCTION_WRITER_ROLE};`
  assert.equal(production.split(tombstoneReset).length, 2, "production must reset legacy tombstone INSERT once")
  assert.doesNotMatch(staging, /REVOKE INSERT ON TABLE public\.withdrawn_users/)
  assert.equal(
    normalizeWriterGrants(production.replace(tombstoneReset, ""), PRODUCTION_WRITER_ROLE),
    normalizeWriterGrants(staging, STAGING_WRITER_ROLE),
  )
})

test("production writer grants stay locked to the writer audit contract", async () => {
  const sql = await readFile(productionWriterUrl, "utf8")
  const selectTables = identifiers(sql.match(new RegExp(`GRANT SELECT ON TABLE\\s+([\\s\\S]*?)\\s+TO ${PRODUCTION_WRITER_ROLE};`))[1])
  const sequences = identifiers(sql.match(new RegExp(`GRANT USAGE, SELECT ON SEQUENCE\\s+([\\s\\S]*?)\\s+TO ${PRODUCTION_WRITER_ROLE};`))[1])

  assert.deepEqual([...selectTables].sort(), [...REQUIRED_TABLES].sort())
  assert.deepEqual([...sequences].sort(), [...REQUIRED_SEQUENCES].sort())
  const deleteTargets = [...sql.matchAll(/GRANT[^\n]*DELETE ON TABLE ([^;]+?)\s+TO /g)].flatMap((match) => identifiers(match[1]))
  for (const [name, privilege] of REQUIRED_TABLE_PRIVILEGES) {
    if (privilege === "DELETE") {
      assert.ok(deleteTargets.includes(name), `DELETE ${name}`)
      continue
    }
    assert.match(sql, /GRANT INSERT, UPDATE, DELETE ON TABLE project_status_options/)
    assert.equal(name, "project_status_options")
  }
  for (const [name, privilege, columns] of REQUIRED_COLUMN_PRIVILEGES) {
    assert.deepEqual(columnGrant(sql, privilege, name), columns, `${name} ${privilege} columns`)
  }
})

test("production reader grants match staging reader grants except the role name", async () => {
  const [staging, production] = await Promise.all([
    readFile(stagingReaderUrl, "utf8"),
    readFile(productionReaderUrl, "utf8"),
  ])

  assert.match(production, /BEGIN;/)
  assert.match(production, /COMMIT;\s*$/)
  assert.match(production, new RegExp(`TO ${PRODUCTION_READER_ROLE};`))
  assert.doesNotMatch(production, new RegExp(`\\b${READER_ROLE}\\b`))
  assert.doesNotMatch(production, /TO workers_reader;/)
  assert.doesNotMatch(staging, /renote_workers_reader|renote_prod_workers_reader/)
  assert.doesNotMatch(production, /CREATE ROLE|PASSWORD/i)
  assert.doesNotMatch(stripSqlComments(production), /GRANT ALL\b|INSERT|UPDATE|DELETE/i)
  assert.equal(
    normalizeReaderGrants(production, PRODUCTION_READER_ROLE),
    normalizeReaderGrants(staging, READER_ROLE),
  )
})

test("production reader grants are SELECT-only on the current read surface", async () => {
  const sql = await readFile(productionReaderUrl, "utf8")

  assert.match(sql, /^--/)
  assert.match(sql, /BEGIN;/)
  assert.match(sql, /COMMIT;\s*$/)
  assert.match(sql, new RegExp(`TO ${PRODUCTION_READER_ROLE};`))
  assert.doesNotMatch(sql, new RegExp(`\\b${STAGING_WRITER_ROLE}\\b|\\b${PRODUCTION_WRITER_ROLE}\\b`))
  assert.doesNotMatch(sql, /TO workers_reader;/)
  assert.doesNotMatch(stripSqlComments(sql), /CREATE ROLE|PASSWORD|GRANT ALL\b|INSERT|UPDATE|DELETE/i)
  const selectTables = identifiers(sql.match(new RegExp(`GRANT SELECT ON TABLE\\s+([\\s\\S]*?)\\s+TO ${PRODUCTION_READER_ROLE};`))[1])
  assert.deepEqual([...selectTables].sort(), [...REQUIRED_READER_TABLES].sort())
  assert.ok(
    !selectTables.some((name) => name.startsWith("ai_")),
    "reader must not select ai_* tables removed by drop-ai-remnants-production.sql",
  )
})

test("staging bootstrap uses environment-specific RLS policies and fails closed", async () => {
  const sql = await readFile(
    new URL("../sql/product-events-staging-bootstrap.sql", import.meta.url),
    "utf8",
  )
  const bare = stripSqlComments(sql)

  // Staging and production share one database where renote_workers_* policies
  // already belong to the production roles; reusing those names would leave
  // the staging roles denied by RLS (42501) while the guard reports success.
  for (const table of ["product_events", "withdrawn_users"]) {
    assert.match(bare, new RegExp(`ALTER TABLE public\\.${table} ENABLE ROW LEVEL SECURITY`))
    assert.match(bare, new RegExp(`CREATE POLICY renote_workers_staging_writer_all ON public\\.${table}`))
    assert.match(bare, new RegExp(`CREATE POLICY renote_workers_staging_reader_select ON public\\.${table}`))
  }
  assert.doesNotMatch(bare, /CREATE POLICY\s+renote_workers_(writer_all|reader_select)\b/)
  assert.match(bare, /REVOKE ALL ON TABLE public\.withdrawn_users FROM %I/)
})

test('Bot write bootstrap and security chain keep the audit surface separate from generic CRUD',async()=>{
  const [bootstrap, chain, workflow] = await Promise.all([
    readFile(new URL('../sql/create-bot-writes-production.sql', import.meta.url), 'utf8'),
    readFile(new URL('../sql/ci/production-chain.txt', import.meta.url), 'utf8'),
    readFile(new URL('../../.github/workflows/harness-check.yml', import.meta.url), 'utf8'),
  ]);
  assert.match(bootstrap,/GRANT INSERT\(actor_user_id,action,target_type,target_id,summary,request_id,source,result\) ON public.audit_logs/);
  assert.doesNotMatch(stripSqlComments(bootstrap),/SECURITY DEFINER|GRANT ALL|DISABLE ROW LEVEL SECURITY/i);
  const files = chain.split('\n').filter(n => n && !n.startsWith('#'));
  for (const name of ['revoke-api-roles-production.sql', 'create-idempotency-keys-production.sql', 'bot-refresh-reuse-production.sql', 'create-bot-requests-production.sql', 'create-bot-request-wakeups-production.sql', 'prune-bot-requests-production.sql', 'add-bot-assignee-routes-production.sql', 'add-muse-mcp-production.sql']) assert.ok(files.includes(name), name);
  assert.ok(files.indexOf('create-bot-connections-production.sql') < files.indexOf('create-bot-writes-production.sql'));
  assert.match(workflow, /bin\/check-security-db-upgrade/);

});


test('SQL-only production changes always run the BASE upgrade check without migration down/up', async () => {
  const workflow = await readFile(new URL('../../.github/workflows/harness-check.yml', import.meta.url), 'utf8');
  assert.match(workflow, /bin\/load-sql-schema/);
  assert.match(workflow, /bin\/check-security-db-upgrade/);
  assert.doesNotMatch(workflow, /db:migrate:(?:down|up)|steps\.migrations/);
});
