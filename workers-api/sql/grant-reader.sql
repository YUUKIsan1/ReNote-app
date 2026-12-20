-- SELECT-only privileges for the existing staging Hyperdrive login workers_reader.
-- Do not create a new role. Apply with an owner-local admin connection; do not store credentials here.

BEGIN;

GRANT CONNECT ON DATABASE postgres TO workers_reader;
GRANT USAGE ON SCHEMA public TO workers_reader;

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
TO workers_reader;

COMMIT;
