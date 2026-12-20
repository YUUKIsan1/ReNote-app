-- Production reader grants for renote_prod_workers_reader.
-- SELECT-only privileges for the current Workers read surface.
-- Apply after create-production-roles.sql via owner-local
-- RENOTE_PRODUCTION_ADMIN_DATABASE_URL.

BEGIN;

GRANT CONNECT ON DATABASE postgres TO renote_prod_workers_reader;
GRANT USAGE ON SCHEMA public TO renote_prod_workers_reader;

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
  notifications,
  journal_entries,
  focus_sessions,
  withdrawn_users,
  channels,
  channel_invites,
  memo_channels,
  memo_shares,
  channel_memberships,
  memo_comments,
  follows,
  notion_connections,
  google_calendar_connections,
  product_events
TO renote_prod_workers_reader;

COMMIT;
