import { createHash } from "node:crypto";
import { authzSchemaSql } from "../../scripts/schema-source.mjs";
import { Pool } from "pg";

// Real-Postgres fixture for the authorization contract tests ().
// AUTHZ_TEST_DATABASE_URL points at a disposable database; on the harness CI
// job it is the postgres:16 service container. Locally, create it once:
// When the variable is unset the tests skip themselves (test file guards on
// authzDbAvailable()) so environments without a database keep working.


export function authzDbUrl() {
  return process.env.AUTHZ_TEST_DATABASE_URL ?? null;
}

// `node --test` runs each test file in its own process in parallel, so
// process-local "already initialized" flags do NOT serialize the destructive
// init below — two files racing on it hit 42P07 (relation already exists).
// Initialization is serialized across processes with a Postgres advisory
// lock and gated by a marker table that stores the fingerprint of what ran:
// sha256(AUTHZ_TEST_RUN_ID + initStatements). Editing the fixture/policy SQL
// or starting a new run (test/run-authz.mjs and the authz-db CI job export a
// fresh AUTHZ_TEST_RUN_ID per invocation) re-initializes under the lock
// instead of silently testing a stale schema — a reused local database can
// never pass on yesterday's fixture. When the run id is unset (e.g. pnpm test
// across all files), matching fingerprints still skip init safely because
// every seed below is unique-suffixed.
const INIT_LOCK_KEY = 811001;

export async function authzInitOnce(client, markerTable, initStatements) {
  const fingerprint = createHash("sha256")
    .update(`${process.env.AUTHZ_TEST_RUN_ID ?? ""}\n${initStatements}`)
    .digest("hex");
  await client.query("SELECT pg_advisory_lock($1)", [INIT_LOCK_KEY]);
  let initError;
  try {
    const { rows } = await client.query("SELECT to_regclass($1) AS marker", [markerTable]);
    if (rows[0].marker) {
      // Older markers (applied_at only) lack the fingerprint column; treat a
      // failed read as stale and re-initialize.
      const current = await client.query(`SELECT fingerprint FROM ${markerTable}`)
        .then((result) => result.rows[0]?.fingerprint ?? null)
        .catch(() => null);
      if (current === fingerprint) return false;
    }
    await client.query(initStatements);
    await client.query(`DROP TABLE IF EXISTS ${markerTable}`);
    await client.query(`CREATE TABLE ${markerTable} (fingerprint text NOT NULL)`);
    await client.query(`INSERT INTO ${markerTable} VALUES ($1)`, [fingerprint]);
    return true;
  } catch (error) {
    initError = error;
    throw error;
  } finally {
    try {
      // Migration SQL may leave an aborted transaction. PostgreSQL rejects
      // even advisory_unlock until that transaction is rolled back.
      if (initError) await client.query("ROLLBACK");
      const { rows } = await client.query(
        "SELECT pg_advisory_unlock($1) AS unlocked",
        [INIT_LOCK_KEY],
      );
      if (rows[0]?.unlocked !== true) throw new Error("Authorization fixture lock was not released");
    } catch (cleanupError) {
      // Never let a session with an uncertain lock state return to the pool.
      // Ending the session releases any remaining session-level locks.
      const errors = initError ? [initError, cleanupError] : [cleanupError];
      try {
        await client.end();
      } catch (closeError) {
        errors.push(closeError);
      }
      throw new AggregateError(errors, "Authorization fixture cleanup failed");
    }
  }
}

let sharedPool = null;
let schemaReady = null;

export async function makeAuthzDb() {
  const url = authzDbUrl();
  if (!url) throw new Error("AUTHZ_TEST_DATABASE_URL is not set");
  // Each test file owns a pool. Shorten pg's 10s idle wait without unref'ing
  // sockets during async cleanup or closing the pool before file-level hooks.
  if (!sharedPool) sharedPool = new Pool({ connectionString: url, idleTimeoutMillis: 1_000 });
  if (!schemaReady) {
    schemaReady = (async () => {
      const client = await sharedPool.connect();
      try {
        await authzInitOnce(
          client,
          "public._authz_fixture",
          `DROP SCHEMA public CASCADE; CREATE SCHEMA public;\n${authzSchemaSql()}`,
        );
      } finally {
        client.release();
      }
    })();
  }
  await schemaReady;
  const conn = await sharedPool.connect();
  return { pool: sharedPool, client: conn };
}

// The database is shared across parallel test processes, so unique seeds need
// a per-process suffix — a local counter alone collides across files.
let seq = 0;
const runId = `${process.pid}_${Date.now() % 100000}`;
function uniq(name) {
  seq += 1;
  return `${name}_${runId}_${seq}`;
}

export async function seedUser(client, username) {
  const name = uniq(username);
  const result = await client.query(
    `INSERT INTO users (supabase_id, email, username, public_id, display_name, created_at, updated_at)
     VALUES (gen_random_uuid(), $1, $2, $3, $4, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP) RETURNING id::text`,
    // public_id must match ^rn_[a-z0-9]{10}$ (users_public_id_format_check):
    // pid + run timestamp + per-process counter squeezed into 10 chars.
    [`${name}@example.com`, name,
      `rn_${String(process.pid % 10000).padStart(4, "0")}${String(Date.now() % 10000).padStart(4, "0")}${seq.toString(36).padStart(2, "0")}`,
      name],
  );
  return result.rows[0].id;
}

export async function seedProject(client, ownerId, name = "Project", { memberIds = [] } = {}) {
  const result = await client.query(
    `INSERT INTO projects (user_id, name, last_activity_at, created_at, updated_at)
     VALUES ($1::bigint, $2, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP) RETURNING id::text`,
    [ownerId, name],
  );
  const id = result.rows[0].id;
  for (const memberId of memberIds) {
    await client.query(
      `INSERT INTO project_memberships (project_id, user_id, created_at, updated_at) VALUES ($1::bigint, $2::bigint, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
      [id, memberId],
    );
  }
  return id;
}

export async function seedTask(client, ownerId, { projectId = null, title = "Task" } = {}) {
  const result = await client.query(
    `INSERT INTO tasks (user_id, project_id, title, status, created_at, updated_at)
     VALUES ($1::bigint, $2::bigint, $3, 'in_progress', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP) RETURNING id::text`,
    [ownerId, projectId, title],
  );
  return result.rows[0].id;
}

export async function seedDocument(client, ownerId, { projectId = null, title = "Doc", publicationStatus = "draft" } = {}) {
  const result = await client.query(
    `INSERT INTO documents (user_id, project_id, title, document_type, publication_status, published_at, generated_at, created_at, updated_at)
     VALUES ($1::bigint, $2::bigint, $3, 'draft', $4,
       CASE WHEN $4 = 'published' THEN CURRENT_TIMESTAMP ELSE NULL END,
       CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP) RETURNING id::text`,
    [ownerId, projectId, title, publicationStatus],
  );
  return result.rows[0].id;
}

export async function seedMemo(client, ownerId, { projectId = null, text = "memo body", sharedWith = [] } = {}) {
  const result = await client.query(
    `INSERT INTO memos (user_id, project_id, memo_text, status, created_at, updated_at)
     VALUES ($1::bigint, $2::bigint, $3, 'stored', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP) RETURNING id::text`,
    [ownerId, projectId, text],
  );
  const id = result.rows[0].id;
  for (const shareUserId of sharedWith) {
    await client.query(
      `INSERT INTO memo_shares (memo_id, user_id, created_at, updated_at) VALUES ($1::bigint, $2::bigint, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
      [id, shareUserId],
    );
  }
  return id;
}

export async function seedChannel(client, ownerId, { slug, memberIds = [] } = {}) {
  const channelSlug = uniq(slug ?? "chan");
  const result = await client.query(
    `INSERT INTO channels (user_id, slug, name, created_at, updated_at)
     VALUES ($1::bigint, $2, $2, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP) RETURNING id::text`,
    [ownerId, channelSlug],
  );
  const id = result.rows[0].id;
  for (const memberId of memberIds) {
    await client.query(
      `INSERT INTO channel_memberships (channel_id, user_id, role, created_at, updated_at) VALUES ($1::bigint, $2::bigint, 'member', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
      [id, memberId],
    );
  }
  return { id, slug: channelSlug };
}

export async function seedJournalEntry(client, ownerId, entryDate = "2026-10-08") {
  const result = await client.query(
    `INSERT INTO journal_entries (user_id, entry_date, mode, created_at, updated_at)
     VALUES ($1::bigint, $2, 'focus', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP) RETURNING id::text`,
    [ownerId, entryDate],
  );
  return result.rows[0].id;
}

export async function seedNotification(client, ownerId) {
  const result = await client.query(
    `INSERT INTO notifications (user_id, kind, title, created_at, updated_at)
     VALUES ($1::bigint, 'system', 'notice', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP) RETURNING id::text`,
    [ownerId],
  );
  return result.rows[0].id;
}

export async function seedPushSubscription(client, ownerId) {
  const result = await client.query(
    `INSERT INTO push_subscriptions (user_id, endpoint, auth, p256dh, created_at, updated_at)
     VALUES ($1::bigint, $2::text, 'auth', 'p256dh', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP) RETURNING id::text`,
    [ownerId, `https://push.example/${uniq("ep")}`],
  );
  return result.rows[0].id;
}

export async function seedCalendarList(client, ownerId) {
  const result = await client.query(
    `INSERT INTO calendar_lists (user_id, name, created_at, updated_at)
     VALUES ($1::bigint, 'Main', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP) RETURNING id::text`,
    [ownerId],
  );
  return result.rows[0].id;
}

export async function seedCalendarEvent(client, ownerId, listId) {
  const result = await client.query(
    `INSERT INTO calendar_events (calendar_list_id, user_id, title, start_at, end_at, created_at, updated_at)
     VALUES ($1::bigint, $2::bigint, 'event', '2026-10-09T09:00:00Z', '2026-10-09T10:00:00Z', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP) RETURNING id::text`,
    [listId, ownerId],
  );
  return result.rows[0].id;
}

export async function seedProjectInvite(client, projectId, createdById, token) {
  const value = uniq(token ?? "invite");
  await client.query(
    `INSERT INTO project_invites (project_id, created_by_id, token, created_at, updated_at)
     VALUES ($1::bigint, $2::bigint, $3, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
    [projectId, createdById, value],
  );
  return value;
}

export async function seedChannelInvite(client, channelId, createdById, token) {
  const value = uniq(token ?? "cinvite");
  await client.query(
    `INSERT INTO channel_invites (channel_id, created_by_id, token, created_at, updated_at)
     VALUES ($1::bigint, $2::bigint, $3, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
    [channelId, createdById, value],
  );
  return value;
}
