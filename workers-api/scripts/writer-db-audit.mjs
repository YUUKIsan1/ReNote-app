import { pathToFileURL } from "node:url";
import { Pool } from "pg";
import { assertNoAuditMaintenance } from "./audit-maintenance-boundary.mjs";

export const STAGING_WRITER_ROLE = "renote_workers_writer";
export const PRODUCTION_WRITER_ROLE = "renote_prod_workers_writer";
const WRITER_ROLES = new Set([STAGING_WRITER_ROLE, PRODUCTION_WRITER_ROLE]);

export function resolveWriterRole(value = process.env.RENOTE_WORKERS_WRITER_ROLE) {
  if (value == null || String(value).trim() === "") return STAGING_WRITER_ROLE;
  const role = String(value).trim();
  if (!WRITER_ROLES.has(role)) throw new Error("RENOTE_WORKERS_WRITER_ROLE is invalid");
  return role;
}

function writerUrlRoleError(role) {
  return `writer database URL must use ${role} over PostgreSQL`;
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export const REQUIRED_TABLES = [
  "users", "projects", "project_memberships", "project_invites", "project_status_options",
  "tasks", "task_status_events", "documents", "memos", "focus_sessions", "journal_entries",
  "withdrawn_users",
  "notifications", "push_subscriptions",
  "channels", "channel_invites", "memo_channels", "memo_shares", "channel_memberships", "channel_suggestion_rejections", "memo_comments",
  "calendar_lists", "calendar_events", "calendar_event_participants", "follows",
  "product_events",
];
export const REQUIRED_TABLE_PRIVILEGES = [
  ["projects", "DELETE"],
  ["project_status_options", "INSERT"], ["project_status_options", "UPDATE"], ["project_status_options", "DELETE"],
  ["project_invites", "DELETE"], ["project_memberships", "DELETE"], ["tasks", "DELETE"],
  ["task_status_events", "DELETE"],
  ["documents", "DELETE"],
  ["notifications", "DELETE"], ["push_subscriptions", "DELETE"],
  ["memos", "DELETE"], ["memo_channels", "DELETE"], ["channel_suggestion_rejections", "DELETE"],
  ["memo_comments", "DELETE"], ["memo_shares", "DELETE"],
  ["calendar_lists", "DELETE"],
  ["calendar_event_participants", "DELETE"],
  ["channels", "DELETE"], ["channel_invites", "DELETE"], ["channel_memberships", "DELETE"],
  ["journal_entries", "DELETE"],
  ["follows", "DELETE"],
  ...[
    "users", "focus_sessions", "calendar_events", "google_calendar_connections", "notion_connections",
  ].map((table) => [table, "DELETE"]),
];
export const REQUIRED_COLUMN_PRIVILEGES = [
  ["projects", "INSERT", ["user_id", "name", "description", "outcome", "last_activity_at", "created_at", "updated_at"]],
  ["projects", "UPDATE", ["name", "description", "outcome", "board_settings", "last_activity_at", "updated_at", "completed_at"]],
  ["project_invites", "INSERT", ["project_id", "created_by_id", "token", "created_at", "updated_at"]],
  ["project_memberships", "INSERT", ["project_id", "user_id", "created_at", "updated_at"]],
  ["tasks", "INSERT", ["user_id", "title", "project_id", "delegation_type", "time_budget_minutes", "scheduled_at", "source_memo_text", "description", "objective", "labels", "checklist", "expected_output", "external_url", "status", "board_position", "project_status_option_id", "ai_plan", "source_memo_id", "created_at", "updated_at"]],
  ["tasks", "UPDATE", ["title", "project_id", "project_status_option_id", "delegation_type", "time_budget_minutes", "scheduled_at", "source_memo_text", "description", "objective", "expected_output", "labels", "checklist", "external_url", "status", "approved_at", "board_position", "sections", "revision_count", "source_memo_id", "reminder_sent_at", "updated_at"]],
  ["task_status_events", "INSERT", ["task_id", "event_type", "from_status", "to_status", "created_at", "updated_at"]],
  ["documents", "INSERT", ["user_id", "title", "document_type", "document_kind", "post_format", "excerpt", "slide_url", "project_id", "source_task_id", "tags", "publication_status", "ship_on", "generated_at", "external_source", "external_id", "aliases", "created_at", "updated_at"]],
  ["documents", "UPDATE", ["title", "document_type", "document_kind", "post_format", "excerpt", "slide_url", "project_id", "source_task_id", "tags", "publication_status", "published_at", "slug", "external_source", "external_id", "generated_at", "closed_at", "ship_on", "updated_at"]],
  ["users", "INSERT", ["supabase_id", "email", "display_name", "username", "public_id", "created_at", "updated_at"]],
  ["withdrawn_users", "INSERT", ["supabase_id", "email"]],
  ["users", "UPDATE", ["task_usage_period_start", "task_usage_count", "journal_reminder_enabled", "journal_reminder_time", "avatar_url", "display_name", "username", "bio", "pilot_statement", "notifications_enabled", "social_links", "onboarding_completed_at", "updated_at"]],
  ["notion_connections", "UPDATE", ["access_token_ciphertext", "workspace_id", "workspace_name", "database_id", "sync_enabled", "last_synced_at", "last_sync_error", "updated_at"]],
  ["notion_connections", "INSERT", ["user_id", "access_token_ciphertext", "workspace_id", "workspace_name", "database_id", "sync_enabled", "last_sync_error", "created_at", "updated_at"]],
  ["notion_connections", "SELECT", ["user_id", "access_token_ciphertext", "database_id", "sync_enabled", "workspace_id", "workspace_name", "last_synced_at", "last_sync_error"]],
  ["google_calendar_connections", "UPDATE", ["access_token_ciphertext", "refresh_token_ciphertext", "token_expires_at", "google_account_email", "google_account_id", "scope", "last_sync_error", "updated_at"]],
  ["google_calendar_connections", "INSERT", ["user_id", "access_token_ciphertext", "refresh_token_ciphertext", "token_expires_at", "google_account_email", "google_account_id", "scope", "last_sync_error", "created_at", "updated_at"]],
  ["google_calendar_connections", "SELECT", ["user_id", "access_token_ciphertext", "refresh_token_ciphertext", "token_expires_at", "google_account_email", "google_account_id", "scope", "last_sync_error", "updated_at"]],
  ["focus_sessions", "INSERT", ["user_id", "channel_id", "task_id", "planned_seconds", "status", "started_at", "created_at", "updated_at"]],
  ["focus_sessions", "UPDATE", ["task_id", "channel_id", "status", "paused_at", "paused_seconds", "duration_seconds", "ended_at", "updated_at"]],
  ["channels", "INSERT", ["user_id", "name", "slug", "description", "color", "pinned", "position", "created_at", "updated_at"]],
  ["channels", "UPDATE", ["name", "description", "color", "pinned", "position", "updated_at"]],
  ["channel_memberships", "INSERT", ["channel_id", "user_id", "role", "created_at", "updated_at"]],
  ["channel_invites", "INSERT", ["channel_id", "created_by_id", "token", "created_at", "updated_at"]],
  ["journal_entries", "INSERT", ["user_id", "entry_date", "mode", "title", "body", "created_at", "updated_at"]],
  ["journal_entries", "UPDATE", ["entry_date", "mode", "title", "body", "updated_at"]],
  ["notifications", "INSERT", ["user_id", "kind", "title", "body", "cta", "is_read", "created_at", "updated_at"]],
  ["notifications", "UPDATE", ["is_read", "updated_at"]],
  ["push_subscriptions", "INSERT", ["user_id", "endpoint", "p256dh", "auth", "created_at", "updated_at"]],
  ["push_subscriptions", "UPDATE", ["user_id", "p256dh", "auth", "updated_at"]],
  ["memos", "INSERT", ["user_id", "memo_text", "status", "ai_suggestion", "project_id", "created_at", "updated_at"]],
  ["memos", "UPDATE", ["memo_text", "project_id", "status", "ai_suggestion", "updated_at"]],
  ["memo_channels", "INSERT", ["memo_id", "channel_id", "source", "created_at", "updated_at"]],
  ["memo_channels", "UPDATE", ["source", "confidence", "updated_at"]],
  ["memo_comments", "INSERT", ["memo_id", "author_id", "body", "created_at", "updated_at"]],
  ["calendar_lists", "INSERT", ["user_id", "name", "color", "visible", "created_at", "updated_at"]],
  ["calendar_lists", "UPDATE", ["name", "color", "visible", "updated_at"]],
  ["calendar_event_participants", "UPDATE", ["response_status", "updated_at"]],
  ["calendar_events", "INSERT", ["user_id", "calendar_list_id", "title", "description", "start_at", "end_at", "visibility", "created_at", "updated_at"]],
  ["calendar_events", "UPDATE", ["calendar_list_id", "title", "description", "start_at", "end_at", "visibility", "reminder_sent_at", "updated_at"]],
  ["calendar_event_participants", "INSERT", ["calendar_event_id", "user_id", "response_status", "created_at", "updated_at"]],
  ["follows", "INSERT", ["follower_id", "followee_id", "created_at", "updated_at"]],
  // Append-only: INSERT columns only. The withdrawal-compat UPDATE(user_id,
  // anonymous_id) column grant is transitional and removed by
  // product-events-column-update-revoke-production.sql, so it is not a
  // permanent audit requirement.
  ["product_events", "INSERT", ["user_id", "anonymous_id", "event_name", "occurred_at", "surface", "properties", "created_at"]],
];
// Grants for tables the chain may not create yet (e.g. idempotency_keys is
// created by create-idempotency-keys-production.sql after grant-writer.sql
// runs): audited only when the table exists, so both orders verify whatever
// is present.
export const CONDITIONAL_TABLE_PRIVILEGES = [
  ["bot_requests", "SELECT"],
  ["bot_request_wakeups", "SELECT"],
  ["bot_passkey_accounts", "SELECT"],
  ["bot_passkey_credentials", "SELECT"],
  ["idempotency_keys", "SELECT"],
  ["bot_write_receipts", "SELECT"],
];
export const CONDITIONAL_COLUMN_PRIVILEGES = [
  ["bot_requests", "INSERT", ["id", "user_id", "supabase_subject", "connection_id", "client_operation_id", "fingerprint", "source_kind", "source_task_id", "source_document_id", "project_id", "source_version", "operation", "instruction", "source_snapshot", "target_status", "write_request_id"]],
  ["bot_requests", "UPDATE", ["state", "cancelled_at", "completed_at", "result_id", "result_status", "result_version"]],
  ["bot_request_wakeups", "INSERT", ["request_id", "user_id", "supabase_subject", "connection_id", "state"]],
  ["bot_request_wakeups", "UPDATE", ["state", "updated_at"]],
  ["bot_passkey_accounts", "INSERT", ["user_id", "supabase_subject", "rp_id"]],
  ["bot_passkey_credentials", "INSERT", ["id", "user_id", "supabase_subject", "rp_id", "credential_id", "public_key", "counter"]],
  ["bot_passkey_credentials", "UPDATE", ["counter", "revoked_at"]],
  ["audit_logs", "INSERT", ["actor_user_id", "action", "target_type", "target_id", "summary", "request_id", "source", "result"]],
  ["bot_write_receipts", "INSERT", ["connection_id", "request_id", "tool", "fingerprint", "target_id", "status", "version"]],
  ["idempotency_keys", "INSERT", ["user_id", "key", "method", "path", "fingerprint", "status", "body", "created_at"]],
  ["idempotency_keys", "UPDATE", ["method", "path", "fingerprint", "status", "body", "created_at"]],
];
export const CONDITIONAL_FORBIDDEN_TABLE_PRIVILEGES = [
  ...["INSERT", "UPDATE", "DELETE", "TRUNCATE", "REFERENCES", "TRIGGER"].map(p => ["bot_requests", p]),
  ...["INSERT", "UPDATE", "DELETE", "TRUNCATE", "REFERENCES", "TRIGGER"].map(p => ["bot_request_wakeups", p]),
  ...["bot_passkey_accounts", "bot_passkey_credentials"].flatMap(t => ["INSERT", "UPDATE", "DELETE", "TRUNCATE", "REFERENCES", "TRIGGER"].map(p => [t,p])),
  ...["SELECT", "INSERT", "UPDATE", "DELETE", "TRUNCATE", "REFERENCES", "TRIGGER"].map(p => ["audit_logs", p]),
  ...["INSERT", "UPDATE", "DELETE", "TRUNCATE", "REFERENCES", "TRIGGER"].map(p => ["bot_write_receipts", p]),
  ["idempotency_keys", "DELETE"],
  ["idempotency_keys", "TRUNCATE"],
  ["idempotency_keys", "REFERENCES"],
  ["idempotency_keys", "TRIGGER"],
];
export const REQUIRED_SEQUENCES = [
  "users_id_seq", "projects_id_seq", "project_status_options_id_seq", "project_invites_id_seq",
  "project_memberships_id_seq", "tasks_id_seq", "task_status_events_id_seq",
  "documents_id_seq", "notifications_id_seq", "push_subscriptions_id_seq",
  "memos_id_seq", "memo_channels_id_seq", "memo_comments_id_seq", "calendar_lists_id_seq",
  "calendar_events_id_seq", "calendar_event_participants_id_seq", "channels_id_seq", "channel_memberships_id_seq",
  "channel_invites_id_seq",
  "journal_entries_id_seq",
  "focus_sessions_id_seq",
  "follows_id_seq",
  "google_calendar_connections_id_seq",
  "notion_connections_id_seq",
  "product_events_id_seq",
];

export function validateWriterDatabaseUrl(value, expectedRole = resolveWriterRole()) {
  let url;
  try { url = new URL(value); } catch { throw new Error("RENOTE_WORKERS_WRITER_DATABASE_URL is invalid"); }
  const username = decodeURIComponent(url.username);
  const poolerUsername = new RegExp(`^${escapeRegExp(expectedRole)}\\.[a-z0-9]{20}$`).test(username)
    && url.hostname.endsWith(".pooler.supabase.com");
  if (!["postgres:", "postgresql:"].includes(url.protocol) || (username !== expectedRole && !poolerUsername)) {
    throw new Error(writerUrlRoleError(expectedRole));
  }
  return value;
}

export function writerAuditErrorMessage(error) {
  const message = error instanceof Error ? error.message : "";
  for (let current = error; current && typeof current === "object"; current = current.cause) {
    if (current.code === "SELF_SIGNED_CERT_IN_CHAIN") {
      return "writer database audit: TLS certificate chain is not trusted; use the owner-local Session Pooler URL with sslmode=no-verify";
    }
  }
  return message.startsWith("writer database audit:") || message.startsWith("RENOTE_WORKERS_WRITER_DATABASE_URL") || message.startsWith("RENOTE_WORKERS_WRITER_ROLE") || /^writer database URL must use [a-z0-9_]+ over PostgreSQL$/.test(message)
    ? message
    : "writer database audit failed";
}

export async function runWriterDatabaseAudit({ connectionString, PoolImpl = Pool, expectedRole = resolveWriterRole() }) {
  const pool = new PoolImpl({ connectionString: validateWriterDatabaseUrl(connectionString, expectedRole), max: 1, connectionTimeoutMillis: 5_000 });
  try {
    const role = (await pool.query(`SELECT rolname, rolsuper, rolcreatedb, rolcreaterole, rolinherit, rolreplication, rolbypassrls
      FROM pg_roles WHERE rolname = current_user`)).rows[0];
    if (!role || role.rolname !== expectedRole || [role.rolsuper, role.rolcreatedb, role.rolcreaterole, role.rolinherit, role.rolreplication, role.rolbypassrls].some(Boolean)) {
      throw new Error("writer database audit: unsafe role attributes");
    }

    await assertNoAuditMaintenance(pool,"writer");
    const relationChecks = [
      ...REQUIRED_TABLES.map((name) => ["table", name, "SELECT"]),
      ...REQUIRED_TABLE_PRIVILEGES.map(([name, privilege]) => ["table", name, privilege]),
      ...REQUIRED_SEQUENCES.flatMap((name) => [["sequence", name, "USAGE"], ["sequence", name, "SELECT"]]),
    ];
    for (const [kind, name, privilege] of relationChecks) {
      const fn = kind === "sequence" ? "has_sequence_privilege" : "has_table_privilege";
      const result = await pool.query(`SELECT ${fn}(current_user, $1, $2) AS allowed`, [`public.${name}`, privilege]);
      if (result.rows[0]?.allowed !== true) throw new Error("writer database audit: required privilege is missing");
    }
    for (const [name, privilege, columns] of REQUIRED_COLUMN_PRIVILEGES) {
      for (const column of columns) {
        const result = await pool.query(
          "SELECT has_column_privilege(current_user, $1, $2, $3) AS allowed",
          [`public.${name}`, column, privilege],
        );
        if (result.rows[0]?.allowed !== true) throw new Error("writer database audit: required privilege is missing");
      }
    }

    for (const [name, privilege] of CONDITIONAL_TABLE_PRIVILEGES) {
      const exists = await pool.query("SELECT to_regclass($1) IS NOT NULL AS present", [`public.${name}`]);
      if (!exists.rows[0]?.present) continue;
      const result = await pool.query("SELECT has_table_privilege(current_user, $1, $2) AS allowed", [`public.${name}`, privilege]);
      if (result.rows[0]?.allowed !== true) throw new Error("writer database audit: required privilege is missing");
    }
    for (const [name, privilege, columns] of CONDITIONAL_COLUMN_PRIVILEGES) {
      const exists = await pool.query("SELECT to_regclass($1) IS NOT NULL AS present", [`public.${name}`]);
      if (!exists.rows[0]?.present) continue;
      for (const column of columns) {
        const result = await pool.query(
          "SELECT has_column_privilege(current_user, $1, $2, $3) AS allowed",
          [`public.${name}`, column, privilege],
        );
        if (result.rows[0]?.allowed !== true) throw new Error("writer database audit: required privilege is missing");
      }
    }
    for (const [name, privilege] of CONDITIONAL_FORBIDDEN_TABLE_PRIVILEGES) {
      const exists = await pool.query("SELECT to_regclass($1) IS NOT NULL AS present", [`public.${name}`]);
      if (!exists.rows[0]?.present) continue;
      const result = await pool.query("SELECT has_table_privilege(current_user, $1, $2) AS forbidden", [`public.${name}`, privilege]);
      if (result.rows[0]?.forbidden === true) throw new Error("writer database audit: forbidden privilege is present");
    }
    for (const name of ["audit_logs", "bot_write_receipts", "bot_passkey_accounts"]) {
      const exists = await pool.query("SELECT to_regclass($1) IS NOT NULL AS present", [`public.${name}`]);
      if (!exists.rows[0]?.present) continue;
      const result = await pool.query("SELECT has_any_column_privilege(current_user,$1,'UPDATE') AS forbidden", [`public.${name}`]);
      if (result.rows[0]?.forbidden === true) throw new Error("writer database audit: forbidden privilege is present");
      if (name === "audit_logs") {
        const read = await pool.query("SELECT has_any_column_privilege(current_user,$1,'SELECT') AS forbidden", [`public.${name}`]);
        if (read.rows[0]?.forbidden === true) throw new Error("writer database audit: forbidden privilege is present");
      }
    }
    for(const column of ["id","user_id","supabase_subject","rp_id","credential_id","public_key","created_at"]){
      const exists=await pool.query("SELECT to_regclass($1) IS NOT NULL AS present",["public.bot_passkey_credentials"]);
      if(!exists.rows[0]?.present)break;
      const result=await pool.query("SELECT has_column_privilege(current_user,$1,$2,'UPDATE') AS forbidden",["public.bot_passkey_credentials",column]);
      if(result.rows[0]?.forbidden===true)throw new Error("writer database audit: forbidden privilege is present");
    }
    for (const [name, column] of [["audit_logs", "id"], ["audit_logs", "occurred_at"], ["bot_write_receipts", "created_at"]]) {
      const exists = await pool.query("SELECT to_regclass($1) IS NOT NULL AS present", [`public.${name}`]);
      if (!exists.rows[0]?.present) continue;
      const result = await pool.query("SELECT has_column_privilege(current_user,$1,$2,'INSERT') AS forbidden", [`public.${name}`, column]);
      if (result.rows[0]?.forbidden === true) throw new Error("writer database audit: forbidden privilege is present");
    }
    const requests = await pool.query("SELECT to_regclass($1) IS NOT NULL AS present",["public.bot_requests"]);
    if (requests.rows[0]?.present) {
      const extra = await pool.query(`SELECT EXISTS(SELECT 1 FROM pg_attribute
        WHERE attrelid=$1::regclass AND attnum>0 AND NOT attisdropped AND
          ((attname NOT IN ('state','cancelled_at','completed_at','result_id','result_status','result_version','owner_review','owner_reviewed_at','owner_review_note','owner_review_operation_id') AND has_column_privilege(current_user,attrelid,attname,'UPDATE'))
           OR (attname IN ('state','created_at','expires_at','cancelled_at','completed_at','result_id','result_status','result_version')
             AND has_column_privilege(current_user,attrelid,attname,'INSERT')))) AS forbidden`,["public.bot_requests"]);
      if(extra.rows[0]?.forbidden===true)throw new Error("writer database audit: forbidden privilege is present");
    }
    const wakeups = await pool.query("SELECT to_regclass($1) IS NOT NULL AS present", ["public.bot_request_wakeups"]);
    if (wakeups.rows[0]?.present) {
      const extra = await pool.query(`SELECT EXISTS(SELECT 1 FROM pg_attribute
        WHERE attrelid=$1::regclass AND attnum>0 AND NOT attisdropped AND
          ((attname NOT IN ('state','updated_at') AND has_column_privilege(current_user,attrelid,attname,'UPDATE'))
           OR (attname IN ('updated_at') AND has_column_privilege(current_user,attrelid,attname,'INSERT')))) AS forbidden`, ["public.bot_request_wakeups"]);
      if (extra.rows[0]?.forbidden === true) throw new Error("writer database audit: forbidden privilege is present");
    }
    const forbidden = await pool.query(`SELECT
      has_schema_privilege(current_user, 'public', 'CREATE') OR
      has_database_privilege(current_user, current_database(), 'CREATE') AS allowed`);
    if (forbidden.rows[0]?.allowed === true) throw new Error("writer database audit: forbidden privilege is present");
    const auditedTables = new Set([
      ...REQUIRED_TABLES,
      ...REQUIRED_TABLE_PRIVILEGES.map(([relation]) => relation),
      ...REQUIRED_COLUMN_PRIVILEGES.map(([relation]) => relation),
      // CONDITIONAL_* relations are intentionally absent from auditedTables:
      // has_table_privilege errors when the table does not exist yet, and the
      // conditional checks above cover them when it does.
    ]);
    for (const name of auditedTables) {
      const result = await pool.query(`SELECT
        has_table_privilege(current_user, $1, 'TRUNCATE') OR
        has_table_privilege(current_user, $1, 'REFERENCES') OR
        has_table_privilege(current_user, $1, 'TRIGGER') AS forbidden`, [`public.${name}`]);
      if (result.rows[0]?.forbidden === true) throw new Error("writer database audit: forbidden privilege is present");
    }
    return "writer_database_ready";
  } finally {
    await pool.end();
  }
}

async function main() {
  await runWriterDatabaseAudit({
    connectionString: process.env.RENOTE_WORKERS_WRITER_DATABASE_URL,
    expectedRole: resolveWriterRole(),
  });
  process.stdout.write("[audit] Writer database role passed\n");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    process.stderr.write(`[audit] ${writerAuditErrorMessage(error)}\n`);
    process.exitCode = 1;
  });
}
