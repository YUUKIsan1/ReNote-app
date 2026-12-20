import { pathToFileURL } from "node:url";
import { Pool } from "pg";
import { assertNoAuditMaintenance } from "./audit-maintenance-boundary.mjs";

export const READER_ROLE = "workers_reader";
export const PRODUCTION_READER_ROLE = "renote_prod_workers_reader";
export const REQUIRED_READER_TABLES = [
  "users", "projects", "project_memberships", "project_invites", "project_status_options",
  "tasks", "task_status_events", "documents", "memos", "notifications", "journal_entries",
  "focus_sessions", "withdrawn_users", "channels", "memo_channels",
  "memo_shares", "channel_invites", "channel_memberships", "memo_comments", "follows", "notion_connections",
  "google_calendar_connections",
  "product_events",
];

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function validateReaderDatabaseUrl(value, expectedRole = READER_ROLE) {
  let url;
  try { url = new URL(value); } catch { throw new Error("RENOTE_WORKERS_READER_DATABASE_URL is invalid"); }
  const username = decodeURIComponent(url.username);
  const poolerUsername = new RegExp(`^${escapeRegExp(expectedRole)}\\.[a-z0-9]{20}$`).test(username)
    && url.hostname.endsWith(".pooler.supabase.com");
  if (!["postgres:", "postgresql:"].includes(url.protocol) || (username !== expectedRole && !poolerUsername)) {
    throw new Error(`reader database URL must use ${expectedRole} over PostgreSQL`);
  }
  return value;
}

export function readerAuditErrorMessage(error, expectedRole = READER_ROLE) {
  const message = error instanceof Error ? error.message : "";
  return message.startsWith("reader database audit:") || message.startsWith("RENOTE_WORKERS_READER_DATABASE_URL")
    || message === `reader database URL must use ${expectedRole} over PostgreSQL`
    ? message : "reader database audit failed";
}

export async function runReaderDatabaseAudit({ connectionString, expectedRole = READER_ROLE, PoolImpl = Pool }) {
  const pool = new PoolImpl({ connectionString: validateReaderDatabaseUrl(connectionString, expectedRole), max: 1, connectionTimeoutMillis: 5_000 });
  try {
    const role = (await pool.query(`SELECT rolname, rolsuper, rolcreatedb, rolcreaterole, rolinherit, rolreplication, rolbypassrls
      FROM pg_roles WHERE rolname = current_user`)).rows[0];
    if (!role || role.rolname !== expectedRole
      || [role.rolsuper, role.rolcreatedb, role.rolcreaterole, role.rolinherit, role.rolreplication, role.rolbypassrls].some(Boolean)) {
      throw new Error("reader database audit: unsafe role attributes");
    }
    await assertNoAuditMaintenance(pool,"reader");
    for (const table of REQUIRED_READER_TABLES) {
      const privileges = await pool.query(`SELECT
        has_table_privilege(current_user, $1, 'SELECT') AS can_select,
        has_table_privilege(current_user, $1, 'INSERT') OR
        has_table_privilege(current_user, $1, 'UPDATE') OR
        has_table_privilege(current_user, $1, 'DELETE') OR
        has_table_privilege(current_user, $1, 'TRUNCATE') OR
        has_table_privilege(current_user, $1, 'REFERENCES') OR
        has_table_privilege(current_user, $1, 'TRIGGER') AS can_write`,
      [`public.${table}`]);
      if (privileges.rows[0]?.can_select !== true) throw new Error("reader database audit: required SELECT privilege is missing");
      if (privileges.rows[0]?.can_write === true) throw new Error("reader database audit: forbidden table privilege is present");
    }
    const create = await pool.query(`SELECT
      has_schema_privilege(current_user, 'public', 'CREATE') OR
      has_database_privilege(current_user, current_database(), 'CREATE') AS allowed`);
    if (create.rows[0]?.allowed === true) throw new Error("reader database audit: forbidden CREATE privilege is present");
    return "reader_database_ready";
  } finally { await pool.end(); }
}

async function main() {
  const expectedRole = process.env.RENOTE_WORKERS_READER_ROLE || READER_ROLE;
  await runReaderDatabaseAudit({ connectionString: process.env.RENOTE_WORKERS_READER_DATABASE_URL, expectedRole });
  process.stdout.write("[audit] Reader database role passed\n");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    process.stderr.write(`[audit] ${readerAuditErrorMessage(error, process.env.RENOTE_WORKERS_READER_ROLE || READER_ROLE)}\n`);
    process.exitCode = 1;
  });
}
