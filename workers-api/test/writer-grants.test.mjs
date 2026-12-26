import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import test from "node:test"

const grantsUrl = new URL("../sql/grant-writer.sql", import.meta.url)

test("writer grants use one role and apply atomically", async () => {
  const sql = await readFile(grantsUrl, "utf8")

  assert.match(sql, /^BEGIN;/)
  assert.match(sql, /COMMIT;\s*$/)
  assert.match(sql, /TO renote_workers_writer;/)
  assert.doesNotMatch(sql, /workers_task_writer/)
  assert.doesNotMatch(sql, /CREATE ROLE|PASSWORD/i)
  assert.doesNotMatch(sql, /GRANT ALL\b/i)
})

test("writer grants cover selected write domains without changing the reader", async () => {
  const sql = await readFile(grantsUrl, "utf8")

  for (const relation of [
    "projects",
    "tasks",
    "documents",
    "project_status_options",
    "project_invites",
    "project_memberships",
    "task_status_events",
    "notifications",
    "push_subscriptions",
    "journal_entries",
    "withdrawn_users",
    "notion_connections",
    "google_calendar_connections",
  ]) {
    assert.match(sql, new RegExp(`\\b${relation}\\b`), `missing ${relation}`)
  }
  const selectGrant = sql.match(/GRANT SELECT ON TABLE([\s\S]*?)TO renote_workers_writer;/)
  assert.ok(selectGrant, "missing table SELECT grant")
  assert.match(selectGrant[1], /\bwithdrawn_users\b/, "withdrawal tombstone and provisioning check require SELECT")
  assert.match(selectGrant[1], /\bnotifications\b/, "owner-scoped notification writes require SELECT")
  assert.match(selectGrant[1], /\bpush_subscriptions\b/, "owner-scoped push subscription writes require SELECT")
  assert.doesNotMatch(sql, /workers_reader/)
  assert.match(sql, /GRANT UPDATE \(is_read, updated_at\)\s+ON TABLE notifications TO renote_workers_writer;/)
  assert.match(sql, /GRANT UPDATE \(task_usage_period_start, task_usage_count, journal_reminder_enabled, journal_reminder_time, avatar_url, display_name, username, bio, pilot_statement, notifications_enabled, social_links, onboarding_completed_at, updated_at\)\s+ON TABLE users TO renote_workers_writer;/)
  assert.match(sql, /GRANT UPDATE \(access_token_ciphertext, workspace_id, workspace_name, database_id, sync_enabled, last_synced_at, last_sync_error, updated_at\)\s+ON TABLE notion_connections TO renote_workers_writer;/)
  assert.match(sql, /GRANT INSERT \(user_id, access_token_ciphertext, workspace_id, workspace_name, database_id, sync_enabled, last_sync_error, created_at, updated_at\)\s+ON TABLE notion_connections TO renote_workers_writer;/)
  assert.match(sql, /GRANT SELECT \(user_id, access_token_ciphertext, database_id, sync_enabled, workspace_id, workspace_name, last_synced_at, last_sync_error\) ON TABLE notion_connections TO renote_workers_writer;/)
  assert.match(sql, /notion_connections_id_seq/)
  assert.match(sql, /GRANT UPDATE \(access_token_ciphertext, refresh_token_ciphertext, token_expires_at, google_account_email, google_account_id, scope, last_sync_error, updated_at\)\s+ON TABLE google_calendar_connections TO renote_workers_writer;/)
  assert.match(sql, /GRANT INSERT \(user_id, access_token_ciphertext, refresh_token_ciphertext, token_expires_at, google_account_email, google_account_id, scope, last_sync_error, created_at, updated_at\)\s+ON TABLE google_calendar_connections TO renote_workers_writer;/)
  assert.match(sql, /GRANT SELECT \(user_id, access_token_ciphertext, refresh_token_ciphertext, token_expires_at, google_account_email, google_account_id, scope, last_sync_error, updated_at\) ON TABLE google_calendar_connections TO renote_workers_writer;/)
  assert.match(sql, /google_calendar_connections_id_seq/)
  assert.match(sql, /GRANT INSERT \(user_id, entry_date, mode, title, body, created_at, updated_at\)\s+ON TABLE journal_entries TO renote_workers_writer;/)
  assert.match(sql, /GRANT UPDATE \(entry_date, mode, title, body, updated_at\) ON TABLE journal_entries TO renote_workers_writer;/)
  assert.match(sql, /GRANT DELETE ON TABLE journal_entries TO renote_workers_writer;/)
  assert.match(sql, /journal_entries_id_seq/)
  assert.match(sql, /GRANT INSERT \(user_id, channel_id, task_id, planned_seconds, status, started_at, created_at, updated_at\)\s+ON TABLE focus_sessions TO renote_workers_writer;/)
  assert.match(sql, /GRANT UPDATE \(task_id, channel_id, status, paused_at, paused_seconds, duration_seconds, ended_at, updated_at\)\s+ON TABLE focus_sessions TO renote_workers_writer;/)
  assert.match(sql, /focus_sessions_id_seq/)
  assert.match(sql, /GRANT DELETE ON TABLE notifications TO renote_workers_writer;/)
  assert.match(sql, /GRANT INSERT \(user_id, name, slug, description, color, pinned, position, created_at, updated_at\)\s+ON TABLE channels TO renote_workers_writer;/)
  assert.match(sql, /GRANT UPDATE \(name, description, color, pinned, position, updated_at\)\s+ON TABLE channels TO renote_workers_writer;/)
  assert.match(sql, /GRANT INSERT \(channel_id, user_id, role, created_at, updated_at\)\s+ON TABLE channel_memberships TO renote_workers_writer;/)
  assert.match(sql, /GRANT INSERT \(channel_id, created_by_id, token, created_at, updated_at\)\s+ON TABLE channel_invites TO renote_workers_writer;/)
  assert.match(sql, /GRANT DELETE ON TABLE channels, channel_invites, channel_memberships, memo_channels, channel_suggestion_rejections/)
  assert.match(sql, /channels_id_seq, channel_memberships_id_seq,\s+channel_invites_id_seq/)
  assert.match(sql, /GRANT UPDATE \([\s\S]*?source_memo_id[\s\S]*?reminder_sent_at[\s\S]*?\) ON TABLE tasks TO renote_workers_writer;/)
  assert.match(sql, /GRANT DELETE ON TABLE memos, memo_channels, channel_suggestion_rejections, memo_comments, memo_shares TO renote_workers_writer;/)
  assert.match(sql, /GRANT INSERT \([\s\S]*?source_memo_id[\s\S]*?\) ON TABLE tasks TO renote_workers_writer;/)
  assert.match(sql, /GRANT UPDATE \(memo_text, project_id, status, ai_suggestion, updated_at\) ON TABLE memos TO renote_workers_writer;/)
  assert.match(sql, /GRANT INSERT \(memo_id, author_id, body, created_at, updated_at\) ON TABLE memo_comments TO renote_workers_writer;/)
  assert.match(sql, /GRANT UPDATE \(source, confidence, updated_at\) ON TABLE memo_channels TO renote_workers_writer;/)
  assert.match(sql, /memo_comments_id_seq/)
  assert.match(sql, /calendar_lists, calendar_events, calendar_event_participants, follows/)
  assert.match(sql, /GRANT INSERT \(user_id, name, color, visible, created_at, updated_at\) ON TABLE calendar_lists TO renote_workers_writer;/)
  assert.match(sql, /calendar_lists_id_seq/)
  assert.match(sql, /GRANT UPDATE \(name, color, visible, updated_at\) ON TABLE calendar_lists TO renote_workers_writer;/)
  assert.match(sql, /GRANT DELETE ON TABLE calendar_lists TO renote_workers_writer;/)
  assert.match(sql, /GRANT INSERT \(user_id, calendar_list_id, title, description, start_at, end_at, visibility, created_at, updated_at\) ON TABLE calendar_events TO renote_workers_writer;/)
  assert.match(sql, /GRANT UPDATE \(calendar_list_id, title, description, start_at, end_at, visibility, reminder_sent_at, updated_at\) ON TABLE calendar_events TO renote_workers_writer;/)
  assert.match(sql, /GRANT INSERT \(calendar_event_id, user_id, response_status, created_at, updated_at\) ON TABLE calendar_event_participants TO renote_workers_writer;/)
  assert.match(sql, /GRANT DELETE ON TABLE calendar_event_participants TO renote_workers_writer;/)
  assert.match(sql, /GRANT UPDATE \(response_status, updated_at\) ON TABLE calendar_event_participants TO renote_workers_writer;/)
  assert.match(sql, /GRANT DELETE ON TABLE task_status_events TO renote_workers_writer;/)
  assert.match(sql, /GRANT INSERT \(user_id, endpoint, p256dh, auth, created_at, updated_at\)\s+ON TABLE push_subscriptions TO renote_workers_writer;/)
  assert.match(sql, /GRANT UPDATE \(user_id, p256dh, auth, updated_at\) ON TABLE push_subscriptions TO renote_workers_writer;/)
  assert.match(sql, /GRANT DELETE ON TABLE push_subscriptions TO renote_workers_writer;/)
  assert.match(sql, /push_subscriptions_id_seq/)
  for (const relation of [
    "users", "focus_sessions", "calendar_events", "google_calendar_connections", "notion_connections",
  ]) assert.match(sql, new RegExp(`GRANT DELETE ON TABLE[\\s\\S]*?\\b${relation}\\b[\\s\\S]*?TO renote_workers_writer;`))
})

test("writer grants never reference dropped ai_* tables or vault columns", async () => {
  const sql = await readFile(grantsUrl, "utf8")

  assert.doesNotMatch(
    sql,
    /\bai_(?:context_reads|knowledge_sources|memories|memory_builtin_type_label_overrides|memory_custom_types|research_intakes|runs|vault_embeddings|vault_settings)\b|\bvault_(?:path|status|synced_at)\b/,
    "grants must not reference relations/columns removed by drop-ai-remnants-production.sql",
  )
})

test("the channel visibility upgrade grants both writers only the new column", async () => {
  const sql = await readFile(new URL("../sql/add-channel-visibility-production.sql", import.meta.url), "utf8")
  assert.match(sql, /ARRAY\['renote_workers_writer','renote_prod_workers_writer'\]/)
  assert.deepEqual(sql.match(/GRANT [^']+/g), ["GRANT INSERT(visibility), UPDATE(visibility) ON public.channels TO %I"])
})

test("focus declarations and logs grant only the required columns to both writers", async () => {
  const sql = await readFile(new URL("../sql/add-focus-channel-log-production.sql", import.meta.url), "utf8")
  assert.match(sql, /ARRAY\['renote_workers_writer','renote_prod_workers_writer'\]/)
  assert.deepEqual(sql.match(/GRANT [^']+/g), [
    "GRANT INSERT(intention), UPDATE(intention, completion_note, channel_log_hidden) ON public.focus_sessions TO %I",
  ])
})
