-- Production writer grants for renote_prod_workers_writer.
-- Privileges match workers-api/sql/grant-writer.sql. Apply after
-- create-production-roles.sql via owner-local RENOTE_PRODUCTION_ADMIN_DATABASE_URL.

BEGIN;

GRANT CONNECT ON DATABASE postgres TO renote_prod_workers_writer;
GRANT USAGE ON SCHEMA public TO renote_prod_workers_writer;

GRANT SELECT ON TABLE
  users,
  projects,
  project_memberships,
  project_invites,
  project_status_options,
  tasks,
  task_status_events,
  documents,
  memos,
  focus_sessions,
  journal_entries,
  withdrawn_users,
  notifications, channels, channel_invites, memo_channels, memo_shares, channel_memberships,
  channel_suggestion_rejections, memo_comments,
  calendar_lists, calendar_events, calendar_event_participants, follows, push_subscriptions,
  product_events
TO renote_prod_workers_writer;

GRANT INSERT (user_id, name, description, outcome, last_activity_at, created_at, updated_at)
  ON TABLE projects TO renote_prod_workers_writer;
GRANT UPDATE (name, description, outcome, board_settings, last_activity_at, updated_at, completed_at)
  ON TABLE projects TO renote_prod_workers_writer;
GRANT DELETE ON TABLE projects TO renote_prod_workers_writer;

-- idempotency_keys is created by create-idempotency-keys-production.sql,
-- which the release applies after this file — grant only when it exists.
DO $$
BEGIN
  IF to_regclass('public.idempotency_keys') IS NOT NULL THEN
    GRANT SELECT ON TABLE idempotency_keys TO renote_prod_workers_writer;
    GRANT INSERT (user_id, key, method, path, fingerprint, status, body, created_at)
      ON TABLE idempotency_keys TO renote_prod_workers_writer;
    GRANT UPDATE (method, path, fingerprint, status, body, created_at)
      ON TABLE idempotency_keys TO renote_prod_workers_writer;
  END IF;
END $$;

GRANT INSERT, UPDATE, DELETE ON TABLE project_status_options TO renote_prod_workers_writer;
GRANT INSERT (project_id, created_by_id, token, created_at, updated_at)
  ON TABLE project_invites TO renote_prod_workers_writer;
GRANT INSERT (project_id, user_id, created_at, updated_at)
  ON TABLE project_memberships TO renote_prod_workers_writer;
GRANT DELETE ON TABLE project_invites, project_memberships TO renote_prod_workers_writer;

GRANT INSERT (
  user_id, title, project_id, delegation_type, time_budget_minutes, scheduled_at,
  source_memo_text, description, objective, labels, checklist, expected_output,
  external_url, status, board_position, project_status_option_id, ai_plan, source_memo_id,
  created_at, updated_at
) ON TABLE tasks TO renote_prod_workers_writer;
GRANT UPDATE (
  title, project_id, project_status_option_id, delegation_type,
  time_budget_minutes, scheduled_at, source_memo_text, description, objective,
  expected_output, labels, checklist, external_url, status, approved_at,
  board_position, sections, revision_count, source_memo_id, reminder_sent_at, updated_at
) ON TABLE tasks TO renote_prod_workers_writer;
GRANT DELETE ON TABLE tasks TO renote_prod_workers_writer;
GRANT INSERT (task_id, event_type, from_status, to_status, created_at, updated_at)
  ON TABLE task_status_events TO renote_prod_workers_writer;
GRANT DELETE ON TABLE task_status_events TO renote_prod_workers_writer;

GRANT INSERT (
  user_id, title, document_type, document_kind, post_format, excerpt, slide_url,
  project_id, source_task_id, tags, publication_status, ship_on, generated_at, external_source, external_id,
  aliases, created_at, updated_at
) ON TABLE documents TO renote_prod_workers_writer;
GRANT UPDATE (
  title, document_type, document_kind, post_format, excerpt, slide_url,
  project_id, source_task_id, tags, publication_status, published_at, slug,
  external_source, external_id, generated_at, closed_at, ship_on, updated_at
) ON TABLE documents TO renote_prod_workers_writer;
GRANT DELETE ON TABLE documents TO renote_prod_workers_writer;

GRANT UPDATE (task_usage_period_start, task_usage_count, journal_reminder_enabled, journal_reminder_time, avatar_url, display_name, username, bio, pilot_statement, notifications_enabled, social_links, onboarding_completed_at, updated_at)
  ON TABLE users TO renote_prod_workers_writer;
GRANT INSERT (supabase_id, email, display_name, username, public_id, created_at, updated_at)
  ON TABLE users TO renote_prod_workers_writer;
-- Reset legacy table/column INSERTs before granting the append-only inputs.
-- A table-level REVOKE also removes that privilege from every column.
REVOKE INSERT ON TABLE public.withdrawn_users FROM renote_prod_workers_writer;
REVOKE UPDATE, DELETE ON TABLE withdrawn_users FROM renote_prod_workers_writer;
GRANT INSERT (supabase_id, email) ON TABLE withdrawn_users TO renote_prod_workers_writer;
-- 退会後の Storage 回収記録（定期処理が再試行し、完了したら消す）。
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE withdrawal_storage_cleanups TO renote_prod_workers_writer;
GRANT UPDATE (access_token_ciphertext, workspace_id, workspace_name, database_id, sync_enabled, last_synced_at, last_sync_error, updated_at)
  ON TABLE notion_connections TO renote_prod_workers_writer;
GRANT INSERT (user_id, access_token_ciphertext, workspace_id, workspace_name, database_id, sync_enabled, last_sync_error, created_at, updated_at)
  ON TABLE notion_connections TO renote_prod_workers_writer;
GRANT SELECT (user_id, access_token_ciphertext, database_id, sync_enabled, workspace_id, workspace_name, last_synced_at, last_sync_error) ON TABLE notion_connections TO renote_prod_workers_writer;
GRANT UPDATE (access_token_ciphertext, refresh_token_ciphertext, token_expires_at, google_account_email, google_account_id, scope, last_sync_error, updated_at)
  ON TABLE google_calendar_connections TO renote_prod_workers_writer;
GRANT INSERT (user_id, access_token_ciphertext, refresh_token_ciphertext, token_expires_at, google_account_email, google_account_id, scope, last_sync_error, created_at, updated_at)
  ON TABLE google_calendar_connections TO renote_prod_workers_writer;
GRANT SELECT (user_id, access_token_ciphertext, refresh_token_ciphertext, token_expires_at, google_account_email, google_account_id, scope, last_sync_error, updated_at) ON TABLE google_calendar_connections TO renote_prod_workers_writer;
GRANT INSERT (user_id, entry_date, mode, title, body, created_at, updated_at)
  ON TABLE journal_entries TO renote_prod_workers_writer;
GRANT UPDATE (entry_date, mode, title, body, updated_at) ON TABLE journal_entries TO renote_prod_workers_writer;
GRANT DELETE ON TABLE journal_entries TO renote_prod_workers_writer;
GRANT INSERT (user_id, memo_text, status, ai_suggestion, project_id, created_at, updated_at) ON TABLE memos TO renote_prod_workers_writer;
GRANT UPDATE (memo_text, project_id, status, ai_suggestion, updated_at) ON TABLE memos TO renote_prod_workers_writer;
GRANT INSERT (memo_id, channel_id, source, created_at, updated_at) ON TABLE memo_channels TO renote_prod_workers_writer;
GRANT UPDATE (source, confidence, updated_at) ON TABLE memo_channels TO renote_prod_workers_writer;
GRANT INSERT (memo_id, author_id, body, created_at, updated_at) ON TABLE memo_comments TO renote_prod_workers_writer;
GRANT INSERT (user_id, name, color, visible, created_at, updated_at) ON TABLE calendar_lists TO renote_prod_workers_writer;
GRANT UPDATE (name, color, visible, updated_at) ON TABLE calendar_lists TO renote_prod_workers_writer;
GRANT DELETE ON TABLE calendar_lists TO renote_prod_workers_writer;
GRANT UPDATE (response_status, updated_at) ON TABLE calendar_event_participants TO renote_prod_workers_writer;
GRANT INSERT (user_id, calendar_list_id, title, description, start_at, end_at, visibility, created_at, updated_at) ON TABLE calendar_events TO renote_prod_workers_writer;
GRANT UPDATE (calendar_list_id, title, description, start_at, end_at, visibility, reminder_sent_at, updated_at) ON TABLE calendar_events TO renote_prod_workers_writer;
GRANT INSERT (calendar_event_id, user_id, response_status, created_at, updated_at) ON TABLE calendar_event_participants TO renote_prod_workers_writer;
GRANT DELETE ON TABLE calendar_event_participants TO renote_prod_workers_writer;
GRANT DELETE ON TABLE memos, memo_channels, channel_suggestion_rejections, memo_comments, memo_shares TO renote_prod_workers_writer;
GRANT INSERT (user_id, channel_id, task_id, planned_seconds, status, started_at, created_at, updated_at)
  ON TABLE focus_sessions TO renote_prod_workers_writer;
GRANT UPDATE (task_id, channel_id, status, paused_at, paused_seconds, duration_seconds, ended_at, updated_at)
  ON TABLE focus_sessions TO renote_prod_workers_writer;
GRANT DELETE ON TABLE users, focus_sessions, calendar_events,
  google_calendar_connections, notion_connections
TO renote_prod_workers_writer;

GRANT INSERT (user_id, kind, title, body, cta, is_read, created_at, updated_at)
  ON TABLE notifications TO renote_prod_workers_writer;
GRANT UPDATE (is_read, updated_at)
  ON TABLE notifications TO renote_prod_workers_writer;
GRANT DELETE ON TABLE notifications TO renote_prod_workers_writer;
GRANT INSERT (follower_id, followee_id, created_at, updated_at) ON TABLE follows TO renote_prod_workers_writer;
GRANT DELETE ON TABLE follows TO renote_prod_workers_writer;

GRANT INSERT (user_id, name, slug, description, color, pinned, position, created_at, updated_at)
  ON TABLE channels TO renote_prod_workers_writer;
GRANT UPDATE (name, description, color, pinned, position, updated_at)
  ON TABLE channels TO renote_prod_workers_writer;
GRANT INSERT (channel_id, user_id, role, created_at, updated_at)
  ON TABLE channel_memberships TO renote_prod_workers_writer;
GRANT INSERT (channel_id, created_by_id, token, created_at, updated_at)
  ON TABLE channel_invites TO renote_prod_workers_writer;
GRANT DELETE ON TABLE channels, channel_invites, channel_memberships, memo_channels, channel_suggestion_rejections
  TO renote_prod_workers_writer;

GRANT INSERT (user_id, endpoint, p256dh, auth, created_at, updated_at)
  ON TABLE push_subscriptions TO renote_prod_workers_writer;
GRANT UPDATE (user_id, p256dh, auth, updated_at) ON TABLE push_subscriptions TO renote_prod_workers_writer;
GRANT DELETE ON TABLE push_subscriptions TO renote_prod_workers_writer;

-- Append-only telemetry: permanent privileges only. The transitional
-- withdrawal-compat UPDATE(user_id, anonymous_id) column grant is provided
-- by the prod bootstrap SQL (guarded to the pre-lifecycle state) and removed
-- by phase2 prod SQL, so it is intentionally absent here.
GRANT INSERT (user_id, anonymous_id, event_name, occurred_at, surface, properties, created_at) ON TABLE product_events TO renote_prod_workers_writer;

GRANT USAGE, SELECT ON SEQUENCE
  users_id_seq, projects_id_seq,
  project_status_options_id_seq,
  project_invites_id_seq,
  project_memberships_id_seq,
  tasks_id_seq,
  task_status_events_id_seq,
  documents_id_seq,
  notifications_id_seq
  ,memos_id_seq, memo_channels_id_seq, memo_comments_id_seq, calendar_lists_id_seq,
  calendar_events_id_seq, calendar_event_participants_id_seq, channels_id_seq, channel_memberships_id_seq,
  channel_invites_id_seq, journal_entries_id_seq, focus_sessions_id_seq, follows_id_seq,
  google_calendar_connections_id_seq, notion_connections_id_seq,
  push_subscriptions_id_seq, product_events_id_seq
TO renote_prod_workers_writer;

COMMIT;
