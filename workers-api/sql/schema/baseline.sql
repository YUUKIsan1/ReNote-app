-- Empty disposable databases only; never apply to an existing STG/production DB.
-- No application data or Rails migration version rows. Queue/metadata structures retained.
SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;

SET default_tablespace = '';

SET default_table_access_method = heap;

CREATE TABLE public.ar_internal_metadata (
    key character varying NOT NULL,
    value character varying,
    created_at timestamp(6) without time zone NOT NULL,
    updated_at timestamp(6) without time zone NOT NULL
);

CREATE TABLE public.bot_passkey_accounts (
    user_id bigint NOT NULL,
    supabase_subject uuid NOT NULL,
    rp_id text NOT NULL,
    bootstrapped_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    CONSTRAINT bot_passkey_accounts_rp_id_check CHECK (((length(rp_id) >= 1) AND (length(rp_id) <= 253)))
);

CREATE SEQUENCE public.bot_passkey_accounts_user_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.bot_passkey_accounts_user_id_seq OWNED BY public.bot_passkey_accounts.user_id;

CREATE TABLE public.bot_passkey_credentials (
    id uuid NOT NULL,
    user_id bigint NOT NULL,
    supabase_subject uuid NOT NULL,
    rp_id text NOT NULL,
    credential_id text NOT NULL,
    public_key bytea NOT NULL,
    counter bigint NOT NULL,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    revoked_at timestamp with time zone,
    CONSTRAINT bot_passkey_credentials_check CHECK ((revoked_at >= created_at)),
    CONSTRAINT bot_passkey_credentials_counter_check CHECK (((counter >= 0) AND (counter <= '4294967295'::bigint))),
    CONSTRAINT bot_passkey_credentials_credential_id_check CHECK (((length(credential_id) >= 1) AND (length(credential_id) <= 1400) AND (credential_id ~ '^[A-Za-z0-9_-]+$'::text))),
    CONSTRAINT bot_passkey_credentials_public_key_check CHECK (((octet_length(public_key) >= 1) AND (octet_length(public_key) <= 4096))),
    CONSTRAINT bot_passkey_credentials_rp_id_check CHECK (((length(rp_id) >= 1) AND (length(rp_id) <= 253)))
);

CREATE TABLE public.calendar_event_participants (
    id bigint NOT NULL,
    calendar_event_id bigint NOT NULL,
    created_at timestamp(6) without time zone NOT NULL,
    response_status text DEFAULT 'needs_action'::text NOT NULL,
    updated_at timestamp(6) without time zone NOT NULL,
    user_id bigint NOT NULL,
    CONSTRAINT calendar_event_participants_response_status_check CHECK ((response_status = ANY (ARRAY['needs_action'::text, 'accepted'::text, 'declined'::text])))
);

CREATE SEQUENCE public.calendar_event_participants_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.calendar_event_participants_id_seq OWNED BY public.calendar_event_participants.id;

CREATE TABLE public.calendar_events (
    id bigint NOT NULL,
    calendar_list_id bigint NOT NULL,
    created_at timestamp(6) without time zone NOT NULL,
    description text DEFAULT ''::text NOT NULL,
    end_at timestamp(6) without time zone NOT NULL,
    google_event_id character varying,
    meet_candidates jsonb,
    reminder_sent_at timestamp(6) without time zone,
    start_at timestamp(6) without time zone NOT NULL,
    title text NOT NULL,
    updated_at timestamp(6) without time zone NOT NULL,
    user_id bigint NOT NULL,
    visibility text DEFAULT 'private'::text NOT NULL,
    CONSTRAINT calendar_events_end_after_start_check CHECK ((end_at > start_at)),
    CONSTRAINT calendar_events_visibility_check CHECK ((visibility = ANY (ARRAY['private'::text, 'busy'::text])))
);

CREATE SEQUENCE public.calendar_events_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.calendar_events_id_seq OWNED BY public.calendar_events.id;

CREATE TABLE public.calendar_lists (
    id bigint NOT NULL,
    color text DEFAULT 'brand'::text NOT NULL,
    created_at timestamp(6) without time zone NOT NULL,
    name text NOT NULL,
    updated_at timestamp(6) without time zone NOT NULL,
    user_id bigint NOT NULL,
    visible boolean DEFAULT true NOT NULL
);

CREATE SEQUENCE public.calendar_lists_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.calendar_lists_id_seq OWNED BY public.calendar_lists.id;

CREATE TABLE public.channel_invites (
    id bigint NOT NULL,
    channel_id bigint NOT NULL,
    created_at timestamp(6) without time zone NOT NULL,
    created_by_id bigint NOT NULL,
    token character varying NOT NULL,
    updated_at timestamp(6) without time zone NOT NULL
);

CREATE SEQUENCE public.channel_invites_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.channel_invites_id_seq OWNED BY public.channel_invites.id;

CREATE TABLE public.channel_memberships (
    id bigint NOT NULL,
    channel_id bigint NOT NULL,
    created_at timestamp(6) without time zone NOT NULL,
    role text DEFAULT 'member'::text NOT NULL,
    updated_at timestamp(6) without time zone NOT NULL,
    user_id bigint NOT NULL,
    CONSTRAINT channel_memberships_role_check CHECK ((role = ANY (ARRAY['owner'::text, 'member'::text])))
);

CREATE SEQUENCE public.channel_memberships_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.channel_memberships_id_seq OWNED BY public.channel_memberships.id;

CREATE TABLE public.channel_suggestion_rejections (
    id bigint NOT NULL,
    channel_id bigint NOT NULL,
    created_at timestamp(6) without time zone NOT NULL,
    memo_id bigint NOT NULL,
    rejected_at timestamp(6) without time zone NOT NULL,
    updated_at timestamp(6) without time zone NOT NULL
);

CREATE SEQUENCE public.channel_suggestion_rejections_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.channel_suggestion_rejections_id_seq OWNED BY public.channel_suggestion_rejections.id;

CREATE TABLE public.channels (
    id bigint NOT NULL,
    color text DEFAULT 'indigo'::text NOT NULL,
    created_at timestamp(6) without time zone NOT NULL,
    description text DEFAULT ''::text NOT NULL,
    name text NOT NULL,
    pinned boolean DEFAULT false NOT NULL,
    "position" integer DEFAULT 0 NOT NULL,
    slug text NOT NULL,
    updated_at timestamp(6) without time zone NOT NULL,
    user_id bigint NOT NULL,
    CONSTRAINT channels_color_check CHECK ((color = ANY (ARRAY['indigo'::text, 'emerald'::text, 'amber'::text, 'rose'::text, 'sky'::text, 'violet'::text, 'slate'::text]))),
    CONSTRAINT channels_description_length_check CHECK ((char_length(description) <= 500)),
    CONSTRAINT channels_name_length_check CHECK (((char_length(name) >= 1) AND (char_length(name) <= 50))),
    CONSTRAINT channels_position_check CHECK (("position" >= 0))
);

CREATE SEQUENCE public.channels_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.channels_id_seq OWNED BY public.channels.id;

CREATE TABLE public.documents (
    id bigint NOT NULL,
    aliases text[] DEFAULT '{}'::text[] NOT NULL,
    closed_at timestamp(6) without time zone,
    created_at timestamp(6) without time zone NOT NULL,
    document_kind text DEFAULT 'knowledge'::text NOT NULL,
    document_type text NOT NULL,
    excerpt text DEFAULT ''::text NOT NULL,
    external_id character varying,
    external_source character varying,
    generated_at timestamp(6) without time zone NOT NULL,
    post_format text DEFAULT 'article'::text NOT NULL,
    project_id bigint,
    publication_status text DEFAULT 'draft'::text NOT NULL,
    published_at timestamp(6) without time zone,
    ship_on date,
    slide_url text,
    slug character varying,
    source_task_id bigint,
    tags text[] DEFAULT '{}'::text[] NOT NULL,
    title text NOT NULL,
    updated_at timestamp(6) without time zone NOT NULL,
    user_id bigint NOT NULL,
    content_format text DEFAULT 'page'::text NOT NULL,
    CONSTRAINT documents_content_format_check CHECK (((content_format = 'page'::text) OR ((content_format = 'sheet'::text) AND (document_kind = 'knowledge'::text) AND (publication_status = 'draft'::text) AND (post_format = 'article'::text) AND (slide_url IS NULL)))),
    CONSTRAINT documents_document_kind_check CHECK ((document_kind = ANY (ARRAY['knowledge'::text, 'post'::text]))),
    CONSTRAINT documents_document_type_check CHECK ((document_type = ANY (ARRAY['research'::text, 'draft'::text, 'code'::text, 'review'::text]))),
    CONSTRAINT documents_post_format_check CHECK ((post_format = ANY (ARRAY['article'::text, 'slide'::text]))),
    CONSTRAINT documents_publication_status_check CHECK ((publication_status = ANY (ARRAY['draft'::text, 'published'::text])))
);

CREATE SEQUENCE public.documents_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.documents_id_seq OWNED BY public.documents.id;

CREATE TABLE public.focus_sessions (
    id bigint NOT NULL,
    channel_id bigint,
    created_at timestamp(6) without time zone NOT NULL,
    duration_seconds integer DEFAULT 0 NOT NULL,
    ended_at timestamp(6) without time zone,
    paused_at timestamp(6) without time zone,
    paused_seconds integer DEFAULT 0 NOT NULL,
    planned_seconds integer DEFAULT 1500 NOT NULL,
    started_at timestamp(6) without time zone NOT NULL,
    status text DEFAULT 'running'::text NOT NULL,
    task_id bigint,
    updated_at timestamp(6) without time zone NOT NULL,
    user_id bigint NOT NULL,
    intention text,
    completion_note text,
    channel_log_hidden boolean DEFAULT false NOT NULL,
    CONSTRAINT focus_sessions_intention_check CHECK (char_length(btrim(intention)) BETWEEN 1 AND 60),
    CONSTRAINT focus_sessions_completion_note_check CHECK (char_length(btrim(completion_note)) BETWEEN 1 AND 60),
    CONSTRAINT focus_sessions_duration_check CHECK (((duration_seconds >= 0) AND (paused_seconds >= 0))),
    CONSTRAINT focus_sessions_planned_seconds_check CHECK (((planned_seconds >= 300) AND (planned_seconds <= 7200))),
    CONSTRAINT focus_sessions_status_check CHECK ((status = ANY (ARRAY['running'::text, 'paused'::text, 'completed'::text])))
);

CREATE SEQUENCE public.focus_sessions_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.focus_sessions_id_seq OWNED BY public.focus_sessions.id;

CREATE TABLE public.follows (
    id bigint NOT NULL,
    created_at timestamp(6) without time zone NOT NULL,
    followee_id bigint NOT NULL,
    follower_id bigint NOT NULL,
    updated_at timestamp(6) without time zone NOT NULL,
    CONSTRAINT follows_not_self_check CHECK ((follower_id <> followee_id))
);

CREATE SEQUENCE public.follows_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.follows_id_seq OWNED BY public.follows.id;

CREATE TABLE public.google_calendar_connections (
    id bigint NOT NULL,
    access_token_ciphertext text,
    created_at timestamp(6) without time zone NOT NULL,
    google_account_email character varying,
    google_account_id character varying,
    last_sync_error text,
    refresh_token_ciphertext text,
    scope character varying,
    token_expires_at timestamp(6) without time zone,
    updated_at timestamp(6) without time zone NOT NULL,
    user_id bigint NOT NULL
);

CREATE SEQUENCE public.google_calendar_connections_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.google_calendar_connections_id_seq OWNED BY public.google_calendar_connections.id;

CREATE TABLE public.journal_entries (
    id bigint NOT NULL,
    body text DEFAULT ''::text NOT NULL,
    created_at timestamp(6) without time zone NOT NULL,
    entry_date date NOT NULL,
    mode text DEFAULT 'focus'::text NOT NULL,
    title text DEFAULT ''::text NOT NULL,
    updated_at timestamp(6) without time zone NOT NULL,
    user_id bigint NOT NULL,
    CONSTRAINT journal_entries_mode_check CHECK ((mode = ANY (ARRAY['focus'::text, 'inner'::text])))
);

CREATE SEQUENCE public.journal_entries_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.journal_entries_id_seq OWNED BY public.journal_entries.id;

CREATE TABLE public.memo_channels (
    id bigint NOT NULL,
    channel_id bigint NOT NULL,
    confidence numeric(4,3),
    created_at timestamp(6) without time zone NOT NULL,
    memo_id bigint NOT NULL,
    source text DEFAULT 'user'::text NOT NULL,
    updated_at timestamp(6) without time zone NOT NULL,
    CONSTRAINT memo_channels_confidence_check CHECK (((confidence IS NULL) OR ((confidence >= (0)::numeric) AND (confidence <= (1)::numeric)))),
    CONSTRAINT memo_channels_source_check CHECK ((source = ANY (ARRAY['user'::text, 'ai_suggested'::text, 'ai_approved'::text]))),
    CONSTRAINT memo_channels_source_confidence_check CHECK ((((source = 'user'::text) AND (confidence IS NULL)) OR ((source <> 'user'::text) AND (confidence IS NOT NULL))))
);

CREATE SEQUENCE public.memo_channels_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.memo_channels_id_seq OWNED BY public.memo_channels.id;

CREATE TABLE public.memo_comments (
    id bigint NOT NULL,
    author_id bigint NOT NULL,
    body text NOT NULL,
    created_at timestamp(6) without time zone NOT NULL,
    memo_id bigint NOT NULL,
    updated_at timestamp(6) without time zone NOT NULL,
    CONSTRAINT memo_comments_body_length_check CHECK (((char_length(body) >= 1) AND (char_length(body) <= 1000)))
);

CREATE SEQUENCE public.memo_comments_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.memo_comments_id_seq OWNED BY public.memo_comments.id;

CREATE TABLE public.memo_shares (
    id bigint NOT NULL,
    created_at timestamp(6) without time zone NOT NULL,
    memo_id bigint NOT NULL,
    updated_at timestamp(6) without time zone NOT NULL,
    user_id bigint NOT NULL
);

CREATE SEQUENCE public.memo_shares_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.memo_shares_id_seq OWNED BY public.memo_shares.id;

CREATE TABLE public.memos (
    id bigint NOT NULL,
    ai_suggestion jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp(6) without time zone NOT NULL,
    memo_text text NOT NULL,
    project_id bigint,
    status text DEFAULT 'stored'::text NOT NULL,
    updated_at timestamp(6) without time zone NOT NULL,
    user_id bigint NOT NULL,
    CONSTRAINT memos_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'suggested'::text, 'accepted'::text, 'dismissed'::text, 'stored'::text])))
);

CREATE SEQUENCE public.memos_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.memos_id_seq OWNED BY public.memos.id;

CREATE TABLE public.notifications (
    id bigint NOT NULL,
    body text DEFAULT ''::text NOT NULL,
    created_at timestamp(6) without time zone NOT NULL,
    cta jsonb DEFAULT '{}'::jsonb NOT NULL,
    is_read boolean DEFAULT false NOT NULL,
    kind text NOT NULL,
    title text NOT NULL,
    updated_at timestamp(6) without time zone NOT NULL,
    user_id bigint NOT NULL,
    CONSTRAINT notifications_kind_check CHECK ((kind = ANY (ARRAY['ai_completed'::text, 'ai_suggestion'::text, 'revision_done'::text, 'streak_updated'::text, 'achievement'::text, 'mention'::text, 'system'::text, 'journal_reminder'::text, 'event_reminder'::text, 'task_reminder'::text])))
);

CREATE SEQUENCE public.notifications_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.notifications_id_seq OWNED BY public.notifications.id;

CREATE TABLE public.notion_connections (
    id bigint NOT NULL,
    access_token_ciphertext text,
    created_at timestamp(6) without time zone NOT NULL,
    database_id character varying,
    last_sync_error text,
    last_synced_at timestamp(6) without time zone,
    sync_enabled boolean DEFAULT false NOT NULL,
    updated_at timestamp(6) without time zone NOT NULL,
    user_id bigint NOT NULL,
    workspace_id character varying,
    workspace_name character varying
);

CREATE SEQUENCE public.notion_connections_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.notion_connections_id_seq OWNED BY public.notion_connections.id;

CREATE TABLE public.product_events (
    id bigint NOT NULL,
    anonymous_id uuid,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    event_name character varying NOT NULL,
    occurred_at timestamp with time zone NOT NULL,
    properties jsonb DEFAULT '{}'::jsonb NOT NULL,
    surface character varying NOT NULL,
    user_id bigint
);

CREATE SEQUENCE public.product_events_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.product_events_id_seq OWNED BY public.product_events.id;

CREATE TABLE public.project_invites (
    id bigint NOT NULL,
    created_at timestamp(6) without time zone NOT NULL,
    created_by_id bigint NOT NULL,
    project_id bigint NOT NULL,
    token character varying NOT NULL,
    updated_at timestamp(6) without time zone NOT NULL
);

CREATE SEQUENCE public.project_invites_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.project_invites_id_seq OWNED BY public.project_invites.id;

CREATE TABLE public.project_memberships (
    id bigint NOT NULL,
    created_at timestamp(6) without time zone NOT NULL,
    project_id bigint NOT NULL,
    updated_at timestamp(6) without time zone NOT NULL,
    user_id bigint NOT NULL
);

CREATE SEQUENCE public.project_memberships_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.project_memberships_id_seq OWNED BY public.project_memberships.id;

CREATE TABLE public.project_status_options (
    id bigint NOT NULL,
    canonical_status text NOT NULL,
    category text NOT NULL,
    color text DEFAULT 'gray'::text NOT NULL,
    created_at timestamp(6) without time zone NOT NULL,
    key text NOT NULL,
    name text NOT NULL,
    "position" integer DEFAULT 0 NOT NULL,
    project_id bigint NOT NULL,
    updated_at timestamp(6) without time zone NOT NULL,
    CONSTRAINT project_status_options_category_check CHECK ((category = ANY (ARRAY['todo'::text, 'in_progress'::text, 'complete'::text]))),
    CONSTRAINT project_status_options_color_check CHECK ((color = ANY (ARRAY['gray'::text, 'blue'::text, 'purple'::text, 'green'::text, 'red'::text, 'yellow'::text])))
);

CREATE SEQUENCE public.project_status_options_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.project_status_options_id_seq OWNED BY public.project_status_options.id;

CREATE TABLE public.projects (
    id bigint NOT NULL,
    active_task_count integer DEFAULT 0 NOT NULL,
    awaiting_approval_count integer DEFAULT 0 NOT NULL,
    board_settings jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp(6) without time zone NOT NULL,
    description text DEFAULT ''::text NOT NULL,
    favorite boolean DEFAULT false NOT NULL,
    last_activity_at timestamp(6) without time zone NOT NULL,
    name text NOT NULL,
    outcome text DEFAULT ''::text NOT NULL,
    updated_at timestamp(6) without time zone NOT NULL,
    user_id bigint NOT NULL,
    completed_at timestamp(6) without time zone
);

CREATE SEQUENCE public.projects_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.projects_id_seq OWNED BY public.projects.id;

CREATE TABLE public.push_subscriptions (
    id bigint NOT NULL,
    auth text NOT NULL,
    created_at timestamp(6) without time zone NOT NULL,
    endpoint text NOT NULL,
    p256dh text NOT NULL,
    updated_at timestamp(6) without time zone NOT NULL,
    user_id bigint NOT NULL
);

CREATE SEQUENCE public.push_subscriptions_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.push_subscriptions_id_seq OWNED BY public.push_subscriptions.id;

CREATE TABLE public.schema_migrations (
    version character varying NOT NULL
);

CREATE TABLE public.solid_queue_blocked_executions (
    id bigint NOT NULL,
    concurrency_key character varying NOT NULL,
    created_at timestamp(6) without time zone NOT NULL,
    expires_at timestamp(6) without time zone NOT NULL,
    job_id bigint NOT NULL,
    priority integer DEFAULT 0 NOT NULL,
    queue_name character varying NOT NULL
);

CREATE SEQUENCE public.solid_queue_blocked_executions_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.solid_queue_blocked_executions_id_seq OWNED BY public.solid_queue_blocked_executions.id;

CREATE TABLE public.solid_queue_claimed_executions (
    id bigint NOT NULL,
    created_at timestamp(6) without time zone NOT NULL,
    job_id bigint NOT NULL,
    process_id bigint
);

CREATE SEQUENCE public.solid_queue_claimed_executions_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.solid_queue_claimed_executions_id_seq OWNED BY public.solid_queue_claimed_executions.id;

CREATE TABLE public.solid_queue_failed_executions (
    id bigint NOT NULL,
    created_at timestamp(6) without time zone NOT NULL,
    error text,
    job_id bigint NOT NULL
);

CREATE SEQUENCE public.solid_queue_failed_executions_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.solid_queue_failed_executions_id_seq OWNED BY public.solid_queue_failed_executions.id;

CREATE TABLE public.solid_queue_jobs (
    id bigint NOT NULL,
    active_job_id character varying,
    arguments text,
    class_name character varying NOT NULL,
    concurrency_key character varying,
    created_at timestamp(6) without time zone NOT NULL,
    finished_at timestamp(6) without time zone,
    priority integer DEFAULT 0 NOT NULL,
    queue_name character varying NOT NULL,
    scheduled_at timestamp(6) without time zone,
    updated_at timestamp(6) without time zone NOT NULL
);

CREATE SEQUENCE public.solid_queue_jobs_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.solid_queue_jobs_id_seq OWNED BY public.solid_queue_jobs.id;

CREATE TABLE public.solid_queue_pauses (
    id bigint NOT NULL,
    created_at timestamp(6) without time zone NOT NULL,
    queue_name character varying NOT NULL
);

CREATE SEQUENCE public.solid_queue_pauses_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.solid_queue_pauses_id_seq OWNED BY public.solid_queue_pauses.id;

CREATE TABLE public.solid_queue_processes (
    id bigint NOT NULL,
    created_at timestamp(6) without time zone NOT NULL,
    hostname character varying,
    kind character varying NOT NULL,
    last_heartbeat_at timestamp(6) without time zone NOT NULL,
    metadata text,
    name character varying NOT NULL,
    pid integer NOT NULL,
    supervisor_id bigint
);

CREATE SEQUENCE public.solid_queue_processes_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.solid_queue_processes_id_seq OWNED BY public.solid_queue_processes.id;

CREATE TABLE public.solid_queue_ready_executions (
    id bigint NOT NULL,
    created_at timestamp(6) without time zone NOT NULL,
    job_id bigint NOT NULL,
    priority integer DEFAULT 0 NOT NULL,
    queue_name character varying NOT NULL
);

CREATE SEQUENCE public.solid_queue_ready_executions_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.solid_queue_ready_executions_id_seq OWNED BY public.solid_queue_ready_executions.id;

CREATE TABLE public.solid_queue_recurring_executions (
    id bigint NOT NULL,
    created_at timestamp(6) without time zone NOT NULL,
    job_id bigint NOT NULL,
    run_at timestamp(6) without time zone NOT NULL,
    task_key character varying NOT NULL
);

CREATE SEQUENCE public.solid_queue_recurring_executions_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.solid_queue_recurring_executions_id_seq OWNED BY public.solid_queue_recurring_executions.id;

CREATE TABLE public.solid_queue_recurring_tasks (
    id bigint NOT NULL,
    arguments text,
    class_name character varying,
    command character varying(2048),
    created_at timestamp(6) without time zone NOT NULL,
    description text,
    key character varying NOT NULL,
    priority integer DEFAULT 0,
    queue_name character varying,
    schedule character varying NOT NULL,
    static boolean DEFAULT true NOT NULL,
    updated_at timestamp(6) without time zone NOT NULL
);

CREATE SEQUENCE public.solid_queue_recurring_tasks_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.solid_queue_recurring_tasks_id_seq OWNED BY public.solid_queue_recurring_tasks.id;

CREATE TABLE public.solid_queue_scheduled_executions (
    id bigint NOT NULL,
    created_at timestamp(6) without time zone NOT NULL,
    job_id bigint NOT NULL,
    priority integer DEFAULT 0 NOT NULL,
    queue_name character varying NOT NULL,
    scheduled_at timestamp(6) without time zone NOT NULL
);

CREATE SEQUENCE public.solid_queue_scheduled_executions_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.solid_queue_scheduled_executions_id_seq OWNED BY public.solid_queue_scheduled_executions.id;

CREATE TABLE public.solid_queue_semaphores (
    id bigint NOT NULL,
    created_at timestamp(6) without time zone NOT NULL,
    expires_at timestamp(6) without time zone NOT NULL,
    key character varying NOT NULL,
    updated_at timestamp(6) without time zone NOT NULL,
    value integer DEFAULT 1 NOT NULL
);

CREATE SEQUENCE public.solid_queue_semaphores_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.solid_queue_semaphores_id_seq OWNED BY public.solid_queue_semaphores.id;

CREATE TABLE public.task_status_events (
    id bigint NOT NULL,
    created_at timestamp(6) without time zone NOT NULL,
    event_type character varying NOT NULL,
    from_status character varying,
    task_id bigint NOT NULL,
    to_status character varying NOT NULL,
    updated_at timestamp(6) without time zone NOT NULL
);

CREATE SEQUENCE public.task_status_events_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.task_status_events_id_seq OWNED BY public.task_status_events.id;

CREATE TABLE public.tasks (
    id bigint NOT NULL,
    ai_plan jsonb DEFAULT '[]'::jsonb NOT NULL,
    approved_at timestamp(6) without time zone,
    board_position integer DEFAULT 0 NOT NULL,
    checklist jsonb DEFAULT '[]'::jsonb NOT NULL,
    created_at timestamp(6) without time zone NOT NULL,
    delegation_type text DEFAULT 'other'::text NOT NULL,
    description text DEFAULT ''::text NOT NULL,
    expected_output text DEFAULT ''::text NOT NULL,
    external_url text,
    labels jsonb DEFAULT '[]'::jsonb NOT NULL,
    objective text DEFAULT ''::text NOT NULL,
    output_markdown text DEFAULT ''::text NOT NULL,
    project_id bigint,
    project_status_option_id bigint,
    reminder_sent_at timestamp(6) without time zone,
    revision_count integer DEFAULT 0 NOT NULL,
    scheduled_at timestamp(6) without time zone,
    sections jsonb DEFAULT '[]'::jsonb NOT NULL,
    source_memo_id bigint,
    source_memo_text text DEFAULT ''::text NOT NULL,
    status text DEFAULT 'pending'::text NOT NULL,
    time_budget_minutes integer DEFAULT 30 NOT NULL,
    title text NOT NULL,
    updated_at timestamp(6) without time zone NOT NULL,
    user_id bigint NOT NULL,
    CONSTRAINT tasks_board_position_nonneg_check CHECK ((board_position >= 0)),
    CONSTRAINT tasks_delegation_type_check CHECK ((delegation_type = ANY (ARRAY['research'::text, 'draft'::text, 'code'::text, 'review'::text, 'other'::text]))),
    CONSTRAINT tasks_revision_count_nonneg_check CHECK ((revision_count >= 0)),
    CONSTRAINT tasks_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'in_progress'::text, 'waiting_approval'::text, 'approved'::text, 'revising'::text, 'failed'::text])))
);

CREATE SEQUENCE public.tasks_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.tasks_id_seq OWNED BY public.tasks.id;

CREATE TABLE public.users (
    id bigint NOT NULL,
    avatar_url text DEFAULT ''::text NOT NULL,
    bio text DEFAULT ''::text NOT NULL,
    created_at timestamp(6) without time zone NOT NULL,
    display_name text NOT NULL,
    email text NOT NULL,
    journal_reminder_enabled boolean DEFAULT false NOT NULL,
    journal_reminder_time character varying DEFAULT '21:00'::character varying NOT NULL,
    notifications_enabled boolean DEFAULT true NOT NULL,
    onboarding_completed_at timestamp(6) without time zone,
    pilot_statement text DEFAULT ''::text NOT NULL,
    plan text DEFAULT 'free'::text NOT NULL,
    public_id text NOT NULL,
    social_links jsonb DEFAULT '{}'::jsonb NOT NULL,
    supabase_id uuid NOT NULL,
    task_usage_count integer DEFAULT 0 NOT NULL,
    task_usage_period_start date,
    updated_at timestamp(6) without time zone NOT NULL,
    username text NOT NULL,
    CONSTRAINT users_bio_length_check CHECK ((char_length(bio) <= 240)),
    CONSTRAINT users_pilot_statement_length_check CHECK ((char_length(pilot_statement) <= 80)),
    CONSTRAINT users_plan_check CHECK ((plan = ANY (ARRAY['free'::text, 'pro'::text]))),
    CONSTRAINT users_public_id_format_check CHECK ((public_id ~ '^rn_[a-z0-9]{10}$'::text)),
    CONSTRAINT users_task_usage_count_nonnegative_check CHECK ((task_usage_count >= 0)),
    CONSTRAINT users_username_format_check CHECK ((username ~ '^[a-z0-9_]{3,32}$'::text))
);

CREATE SEQUENCE public.users_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.users_id_seq OWNED BY public.users.id;

CREATE TABLE public.withdrawal_storage_cleanups (
    supabase_id uuid NOT NULL,
    attempt_id uuid,
    attempts integer DEFAULT 0 NOT NULL,
    last_attempt_at timestamp with time zone,
    lease_until timestamp with time zone,
    withdrawn_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE public.withdrawn_users (
    supabase_id uuid DEFAULT gen_random_uuid() NOT NULL,
    email text,
    withdrawn_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

ALTER TABLE ONLY public.bot_passkey_accounts ALTER COLUMN user_id SET DEFAULT nextval('public.bot_passkey_accounts_user_id_seq'::regclass);

ALTER TABLE ONLY public.calendar_event_participants ALTER COLUMN id SET DEFAULT nextval('public.calendar_event_participants_id_seq'::regclass);

ALTER TABLE ONLY public.calendar_events ALTER COLUMN id SET DEFAULT nextval('public.calendar_events_id_seq'::regclass);

ALTER TABLE ONLY public.calendar_lists ALTER COLUMN id SET DEFAULT nextval('public.calendar_lists_id_seq'::regclass);

ALTER TABLE ONLY public.channel_invites ALTER COLUMN id SET DEFAULT nextval('public.channel_invites_id_seq'::regclass);

ALTER TABLE ONLY public.channel_memberships ALTER COLUMN id SET DEFAULT nextval('public.channel_memberships_id_seq'::regclass);

ALTER TABLE ONLY public.channel_suggestion_rejections ALTER COLUMN id SET DEFAULT nextval('public.channel_suggestion_rejections_id_seq'::regclass);

ALTER TABLE ONLY public.channels ALTER COLUMN id SET DEFAULT nextval('public.channels_id_seq'::regclass);

ALTER TABLE ONLY public.documents ALTER COLUMN id SET DEFAULT nextval('public.documents_id_seq'::regclass);

ALTER TABLE ONLY public.focus_sessions ALTER COLUMN id SET DEFAULT nextval('public.focus_sessions_id_seq'::regclass);

ALTER TABLE ONLY public.follows ALTER COLUMN id SET DEFAULT nextval('public.follows_id_seq'::regclass);

ALTER TABLE ONLY public.google_calendar_connections ALTER COLUMN id SET DEFAULT nextval('public.google_calendar_connections_id_seq'::regclass);

ALTER TABLE ONLY public.journal_entries ALTER COLUMN id SET DEFAULT nextval('public.journal_entries_id_seq'::regclass);

ALTER TABLE ONLY public.memo_channels ALTER COLUMN id SET DEFAULT nextval('public.memo_channels_id_seq'::regclass);

ALTER TABLE ONLY public.memo_comments ALTER COLUMN id SET DEFAULT nextval('public.memo_comments_id_seq'::regclass);

ALTER TABLE ONLY public.memo_shares ALTER COLUMN id SET DEFAULT nextval('public.memo_shares_id_seq'::regclass);

ALTER TABLE ONLY public.memos ALTER COLUMN id SET DEFAULT nextval('public.memos_id_seq'::regclass);

ALTER TABLE ONLY public.notifications ALTER COLUMN id SET DEFAULT nextval('public.notifications_id_seq'::regclass);

ALTER TABLE ONLY public.notion_connections ALTER COLUMN id SET DEFAULT nextval('public.notion_connections_id_seq'::regclass);

ALTER TABLE ONLY public.product_events ALTER COLUMN id SET DEFAULT nextval('public.product_events_id_seq'::regclass);

ALTER TABLE ONLY public.project_invites ALTER COLUMN id SET DEFAULT nextval('public.project_invites_id_seq'::regclass);

ALTER TABLE ONLY public.project_memberships ALTER COLUMN id SET DEFAULT nextval('public.project_memberships_id_seq'::regclass);

ALTER TABLE ONLY public.project_status_options ALTER COLUMN id SET DEFAULT nextval('public.project_status_options_id_seq'::regclass);

ALTER TABLE ONLY public.projects ALTER COLUMN id SET DEFAULT nextval('public.projects_id_seq'::regclass);

ALTER TABLE ONLY public.push_subscriptions ALTER COLUMN id SET DEFAULT nextval('public.push_subscriptions_id_seq'::regclass);

ALTER TABLE ONLY public.solid_queue_blocked_executions ALTER COLUMN id SET DEFAULT nextval('public.solid_queue_blocked_executions_id_seq'::regclass);

ALTER TABLE ONLY public.solid_queue_claimed_executions ALTER COLUMN id SET DEFAULT nextval('public.solid_queue_claimed_executions_id_seq'::regclass);

ALTER TABLE ONLY public.solid_queue_failed_executions ALTER COLUMN id SET DEFAULT nextval('public.solid_queue_failed_executions_id_seq'::regclass);

ALTER TABLE ONLY public.solid_queue_jobs ALTER COLUMN id SET DEFAULT nextval('public.solid_queue_jobs_id_seq'::regclass);

ALTER TABLE ONLY public.solid_queue_pauses ALTER COLUMN id SET DEFAULT nextval('public.solid_queue_pauses_id_seq'::regclass);

ALTER TABLE ONLY public.solid_queue_processes ALTER COLUMN id SET DEFAULT nextval('public.solid_queue_processes_id_seq'::regclass);

ALTER TABLE ONLY public.solid_queue_ready_executions ALTER COLUMN id SET DEFAULT nextval('public.solid_queue_ready_executions_id_seq'::regclass);

ALTER TABLE ONLY public.solid_queue_recurring_executions ALTER COLUMN id SET DEFAULT nextval('public.solid_queue_recurring_executions_id_seq'::regclass);

ALTER TABLE ONLY public.solid_queue_recurring_tasks ALTER COLUMN id SET DEFAULT nextval('public.solid_queue_recurring_tasks_id_seq'::regclass);

ALTER TABLE ONLY public.solid_queue_scheduled_executions ALTER COLUMN id SET DEFAULT nextval('public.solid_queue_scheduled_executions_id_seq'::regclass);

ALTER TABLE ONLY public.solid_queue_semaphores ALTER COLUMN id SET DEFAULT nextval('public.solid_queue_semaphores_id_seq'::regclass);

ALTER TABLE ONLY public.task_status_events ALTER COLUMN id SET DEFAULT nextval('public.task_status_events_id_seq'::regclass);

ALTER TABLE ONLY public.tasks ALTER COLUMN id SET DEFAULT nextval('public.tasks_id_seq'::regclass);

ALTER TABLE ONLY public.users ALTER COLUMN id SET DEFAULT nextval('public.users_id_seq'::regclass);

ALTER TABLE ONLY public.ar_internal_metadata
    ADD CONSTRAINT ar_internal_metadata_pkey PRIMARY KEY (key);

ALTER TABLE ONLY public.bot_passkey_accounts
    ADD CONSTRAINT bot_passkey_accounts_pkey PRIMARY KEY (user_id);

ALTER TABLE ONLY public.bot_passkey_credentials
    ADD CONSTRAINT bot_passkey_credentials_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.calendar_event_participants
    ADD CONSTRAINT calendar_event_participants_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.calendar_events
    ADD CONSTRAINT calendar_events_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.calendar_lists
    ADD CONSTRAINT calendar_lists_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.channel_invites
    ADD CONSTRAINT channel_invites_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.channel_memberships
    ADD CONSTRAINT channel_memberships_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.channel_suggestion_rejections
    ADD CONSTRAINT channel_suggestion_rejections_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.channels
    ADD CONSTRAINT channels_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.documents
    ADD CONSTRAINT documents_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.focus_sessions
    ADD CONSTRAINT focus_sessions_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.follows
    ADD CONSTRAINT follows_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.google_calendar_connections
    ADD CONSTRAINT google_calendar_connections_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.journal_entries
    ADD CONSTRAINT journal_entries_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.memo_channels
    ADD CONSTRAINT memo_channels_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.memo_comments
    ADD CONSTRAINT memo_comments_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.memo_shares
    ADD CONSTRAINT memo_shares_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.memos
    ADD CONSTRAINT memos_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.notifications
    ADD CONSTRAINT notifications_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.notion_connections
    ADD CONSTRAINT notion_connections_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.product_events
    ADD CONSTRAINT product_events_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.project_invites
    ADD CONSTRAINT project_invites_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.project_memberships
    ADD CONSTRAINT project_memberships_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.project_status_options
    ADD CONSTRAINT project_status_options_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.projects
    ADD CONSTRAINT projects_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.push_subscriptions
    ADD CONSTRAINT push_subscriptions_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.schema_migrations
    ADD CONSTRAINT schema_migrations_pkey PRIMARY KEY (version);

ALTER TABLE ONLY public.solid_queue_blocked_executions
    ADD CONSTRAINT solid_queue_blocked_executions_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.solid_queue_claimed_executions
    ADD CONSTRAINT solid_queue_claimed_executions_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.solid_queue_failed_executions
    ADD CONSTRAINT solid_queue_failed_executions_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.solid_queue_jobs
    ADD CONSTRAINT solid_queue_jobs_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.solid_queue_pauses
    ADD CONSTRAINT solid_queue_pauses_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.solid_queue_processes
    ADD CONSTRAINT solid_queue_processes_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.solid_queue_ready_executions
    ADD CONSTRAINT solid_queue_ready_executions_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.solid_queue_recurring_executions
    ADD CONSTRAINT solid_queue_recurring_executions_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.solid_queue_recurring_tasks
    ADD CONSTRAINT solid_queue_recurring_tasks_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.solid_queue_scheduled_executions
    ADD CONSTRAINT solid_queue_scheduled_executions_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.solid_queue_semaphores
    ADD CONSTRAINT solid_queue_semaphores_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.task_status_events
    ADD CONSTRAINT task_status_events_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.tasks
    ADD CONSTRAINT tasks_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.withdrawal_storage_cleanups
    ADD CONSTRAINT withdrawal_storage_cleanups_pkey PRIMARY KEY (supabase_id);

ALTER TABLE ONLY public.withdrawn_users
    ADD CONSTRAINT withdrawn_users_pkey PRIMARY KEY (supabase_id);

CREATE UNIQUE INDEX bot_passkey_credentials_credential_id_key ON public.bot_passkey_credentials USING btree (credential_id);

CREATE INDEX bot_passkey_credentials_user_id_idx ON public.bot_passkey_credentials USING btree (user_id);

CREATE UNIQUE INDEX idx_on_calendar_event_id_user_id_afd6522000 ON public.calendar_event_participants USING btree (calendar_event_id, user_id);

CREATE INDEX idx_on_user_id_response_status_97b3d07825 ON public.calendar_event_participants USING btree (user_id, response_status);

CREATE INDEX index_calendar_event_participants_on_calendar_event_id ON public.calendar_event_participants USING btree (calendar_event_id);

CREATE INDEX index_calendar_event_participants_on_user_id ON public.calendar_event_participants USING btree (user_id);

CREATE INDEX index_calendar_events_on_calendar_list_id ON public.calendar_events USING btree (calendar_list_id);

CREATE INDEX index_calendar_events_on_calendar_list_id_and_start_at ON public.calendar_events USING btree (calendar_list_id, start_at);

CREATE INDEX index_calendar_events_on_google_event_id ON public.calendar_events USING btree (google_event_id);

CREATE INDEX index_calendar_events_on_user_id ON public.calendar_events USING btree (user_id);

CREATE INDEX index_calendar_events_on_user_id_and_start_at ON public.calendar_events USING btree (user_id, start_at);

CREATE INDEX index_calendar_events_pending_reminders ON public.calendar_events USING btree (start_at) WHERE (reminder_sent_at IS NULL);

CREATE INDEX index_calendar_lists_on_user_id ON public.calendar_lists USING btree (user_id);

CREATE UNIQUE INDEX index_calendar_lists_on_user_id_and_name ON public.calendar_lists USING btree (user_id, name);

CREATE INDEX index_channel_invites_on_channel_id ON public.channel_invites USING btree (channel_id);

CREATE INDEX index_channel_invites_on_created_by_id ON public.channel_invites USING btree (created_by_id);

CREATE UNIQUE INDEX index_channel_invites_on_token ON public.channel_invites USING btree (token);

CREATE INDEX index_channel_memberships_on_channel_id ON public.channel_memberships USING btree (channel_id);

CREATE UNIQUE INDEX index_channel_memberships_on_channel_id_and_user_id ON public.channel_memberships USING btree (channel_id, user_id);

CREATE INDEX index_channel_memberships_on_user_id ON public.channel_memberships USING btree (user_id);

CREATE INDEX index_channel_memberships_on_user_id_and_created_at ON public.channel_memberships USING btree (user_id, created_at);

CREATE UNIQUE INDEX index_channel_rejections_on_memo_and_channel ON public.channel_suggestion_rejections USING btree (memo_id, channel_id);

CREATE INDEX index_channel_suggestion_rejections_on_channel_id ON public.channel_suggestion_rejections USING btree (channel_id);

CREATE INDEX index_channel_suggestion_rejections_on_memo_id ON public.channel_suggestion_rejections USING btree (memo_id);

CREATE UNIQUE INDEX index_channels_on_slug ON public.channels USING btree (slug);

CREATE INDEX index_channels_on_user_id ON public.channels USING btree (user_id);

CREATE INDEX index_channels_on_user_id_and_pinned_and_position ON public.channels USING btree (user_id, pinned, "position");

CREATE INDEX index_channels_on_user_id_and_position ON public.channels USING btree (user_id, "position");

CREATE INDEX index_documents_on_project_id_and_generated_at ON public.documents USING btree (project_id, generated_at);

CREATE INDEX index_documents_on_publication_and_post_format ON public.documents USING btree (publication_status, post_format, published_at);

CREATE UNIQUE INDEX index_documents_on_slug ON public.documents USING btree (slug) WHERE (slug IS NOT NULL);

CREATE INDEX index_documents_on_source_task_id ON public.documents USING btree (source_task_id);

CREATE INDEX index_documents_on_tags ON public.documents USING gin (tags);

CREATE INDEX index_documents_on_user_and_publication ON public.documents USING btree (user_id, publication_status, published_at);

CREATE UNIQUE INDEX index_documents_on_user_external_source_and_external_id ON public.documents USING btree (user_id, external_source, external_id) WHERE ((external_source IS NOT NULL) AND (external_id IS NOT NULL));

CREATE INDEX index_documents_on_user_id ON public.documents USING btree (user_id);

CREATE INDEX index_documents_on_user_id_and_closed_at ON public.documents USING btree (user_id, closed_at);

CREATE INDEX index_documents_on_user_id_and_document_kind_and_generated_at ON public.documents USING btree (user_id, document_kind, generated_at);

CREATE INDEX index_documents_on_user_id_and_generated_at ON public.documents USING btree (user_id, generated_at);

CREATE INDEX index_documents_on_user_id_and_ship_on ON public.documents USING btree (user_id, ship_on);

CREATE UNIQUE INDEX index_focus_sessions_on_active_user ON public.focus_sessions USING btree (user_id) WHERE (status = ANY (ARRAY['running'::text, 'paused'::text]));

CREATE INDEX index_focus_sessions_on_channel_id ON public.focus_sessions USING btree (channel_id);

CREATE INDEX index_focus_sessions_on_channel_id_and_status_and_started_at ON public.focus_sessions USING btree (channel_id, status, started_at);

CREATE INDEX index_focus_sessions_on_task_id ON public.focus_sessions USING btree (task_id);

CREATE INDEX index_focus_sessions_on_user_id ON public.focus_sessions USING btree (user_id);

CREATE INDEX index_focus_sessions_on_user_id_and_ended_at ON public.focus_sessions USING btree (user_id, ended_at);

CREATE INDEX index_follows_on_followee_id ON public.follows USING btree (followee_id);

CREATE UNIQUE INDEX index_follows_on_follower_and_followee ON public.follows USING btree (follower_id, followee_id);

CREATE INDEX index_follows_on_follower_id ON public.follows USING btree (follower_id);

CREATE UNIQUE INDEX index_google_calendar_connections_on_user_id ON public.google_calendar_connections USING btree (user_id);

CREATE INDEX index_journal_entries_on_user_id ON public.journal_entries USING btree (user_id);

CREATE INDEX index_journal_entries_on_user_id_and_entry_date_and_created_at ON public.journal_entries USING btree (user_id, entry_date, created_at);

CREATE INDEX index_memo_channels_on_channel_id ON public.memo_channels USING btree (channel_id);

CREATE INDEX index_memo_channels_on_channel_id_and_source_and_created_at ON public.memo_channels USING btree (channel_id, source, created_at);

CREATE INDEX index_memo_channels_on_memo_id ON public.memo_channels USING btree (memo_id);

CREATE UNIQUE INDEX index_memo_channels_on_memo_id_and_channel_id ON public.memo_channels USING btree (memo_id, channel_id);

CREATE INDEX index_memo_comments_memo_created_at ON public.memo_comments USING btree (memo_id, created_at);

CREATE INDEX index_memo_comments_on_author_id ON public.memo_comments USING btree (author_id);

CREATE INDEX index_memo_comments_on_memo_id ON public.memo_comments USING btree (memo_id);

CREATE INDEX index_memo_shares_on_memo_id ON public.memo_shares USING btree (memo_id);

CREATE UNIQUE INDEX index_memo_shares_on_memo_id_and_user_id ON public.memo_shares USING btree (memo_id, user_id);

CREATE INDEX index_memo_shares_on_user_id ON public.memo_shares USING btree (user_id);

CREATE INDEX index_memos_on_project_id ON public.memos USING btree (project_id);

CREATE INDEX index_memos_on_user_id ON public.memos USING btree (user_id);

CREATE INDEX index_memos_on_user_id_and_created_at ON public.memos USING btree (user_id, created_at);

CREATE INDEX index_memos_on_user_id_and_status_and_created_at ON public.memos USING btree (user_id, status, created_at);

CREATE UNIQUE INDEX index_notifications_journal_reminder_once_per_day ON public.notifications USING btree (user_id, ((((created_at AT TIME ZONE 'UTC'::text) AT TIME ZONE 'Asia/Tokyo'::text))::date)) WHERE (kind = 'journal_reminder'::text);

CREATE INDEX index_notifications_on_user_id ON public.notifications USING btree (user_id);

CREATE INDEX index_notifications_on_user_id_and_is_read_and_created_at ON public.notifications USING btree (user_id, is_read, created_at);

CREATE INDEX index_notifications_on_user_id_and_kind_and_created_at ON public.notifications USING btree (user_id, kind, created_at);

CREATE UNIQUE INDEX index_notion_connections_on_user_id ON public.notion_connections USING btree (user_id);

CREATE INDEX index_product_events_on_event_name_and_occurred_at ON public.product_events USING btree (event_name, occurred_at);

CREATE INDEX index_product_events_on_user_id_and_event_name_and_occurred_at ON public.product_events USING btree (user_id, event_name, occurred_at);

CREATE INDEX index_project_invites_on_created_by_id ON public.project_invites USING btree (created_by_id);

CREATE INDEX index_project_invites_on_project_id ON public.project_invites USING btree (project_id);

CREATE UNIQUE INDEX index_project_invites_on_token ON public.project_invites USING btree (token);

CREATE INDEX index_project_memberships_on_project_id ON public.project_memberships USING btree (project_id);

CREATE UNIQUE INDEX index_project_memberships_on_project_id_and_user_id ON public.project_memberships USING btree (project_id, user_id);

CREATE INDEX index_project_memberships_on_user_id ON public.project_memberships USING btree (user_id);

CREATE INDEX index_project_status_options_on_project_id ON public.project_status_options USING btree (project_id);

CREATE UNIQUE INDEX index_project_status_options_on_project_id_and_key ON public.project_status_options USING btree (project_id, key);

CREATE INDEX index_projects_on_user_id ON public.projects USING btree (user_id);

CREATE INDEX index_projects_on_user_id_and_favorite_and_last_activity_at ON public.projects USING btree (user_id, favorite, last_activity_at);

CREATE INDEX index_projects_on_user_id_and_last_activity_at ON public.projects USING btree (user_id, last_activity_at);

CREATE UNIQUE INDEX index_push_subscriptions_on_endpoint ON public.push_subscriptions USING btree (endpoint);

CREATE INDEX index_push_subscriptions_on_user_id ON public.push_subscriptions USING btree (user_id);

CREATE INDEX index_solid_queue_blocked_executions_for_maintenance ON public.solid_queue_blocked_executions USING btree (expires_at, concurrency_key);

CREATE INDEX index_solid_queue_blocked_executions_for_release ON public.solid_queue_blocked_executions USING btree (concurrency_key, priority, job_id);

CREATE UNIQUE INDEX index_solid_queue_blocked_executions_on_job_id ON public.solid_queue_blocked_executions USING btree (job_id);

CREATE UNIQUE INDEX index_solid_queue_claimed_executions_on_job_id ON public.solid_queue_claimed_executions USING btree (job_id);

CREATE INDEX index_solid_queue_claimed_executions_on_process_id_and_job_id ON public.solid_queue_claimed_executions USING btree (process_id, job_id);

CREATE INDEX index_solid_queue_dispatch_all ON public.solid_queue_scheduled_executions USING btree (scheduled_at, priority, job_id);

CREATE UNIQUE INDEX index_solid_queue_failed_executions_on_job_id ON public.solid_queue_failed_executions USING btree (job_id);

CREATE INDEX index_solid_queue_jobs_for_alerting ON public.solid_queue_jobs USING btree (scheduled_at, finished_at);

CREATE INDEX index_solid_queue_jobs_for_filtering ON public.solid_queue_jobs USING btree (queue_name, finished_at);

CREATE INDEX index_solid_queue_jobs_on_active_job_id ON public.solid_queue_jobs USING btree (active_job_id);

CREATE INDEX index_solid_queue_jobs_on_class_name ON public.solid_queue_jobs USING btree (class_name);

CREATE INDEX index_solid_queue_jobs_on_finished_at ON public.solid_queue_jobs USING btree (finished_at);

CREATE UNIQUE INDEX index_solid_queue_pauses_on_queue_name ON public.solid_queue_pauses USING btree (queue_name);

CREATE INDEX index_solid_queue_poll_all ON public.solid_queue_ready_executions USING btree (priority, job_id);

CREATE INDEX index_solid_queue_poll_by_queue ON public.solid_queue_ready_executions USING btree (queue_name, priority, job_id);

CREATE INDEX index_solid_queue_processes_on_last_heartbeat_at ON public.solid_queue_processes USING btree (last_heartbeat_at);

CREATE UNIQUE INDEX index_solid_queue_processes_on_name_and_supervisor_id ON public.solid_queue_processes USING btree (name, supervisor_id);

CREATE INDEX index_solid_queue_processes_on_supervisor_id ON public.solid_queue_processes USING btree (supervisor_id);

CREATE UNIQUE INDEX index_solid_queue_ready_executions_on_job_id ON public.solid_queue_ready_executions USING btree (job_id);

CREATE UNIQUE INDEX index_solid_queue_recurring_executions_on_job_id ON public.solid_queue_recurring_executions USING btree (job_id);

CREATE UNIQUE INDEX index_solid_queue_recurring_executions_on_task_key_and_run_at ON public.solid_queue_recurring_executions USING btree (task_key, run_at);

CREATE UNIQUE INDEX index_solid_queue_recurring_tasks_on_key ON public.solid_queue_recurring_tasks USING btree (key);

CREATE INDEX index_solid_queue_recurring_tasks_on_static ON public.solid_queue_recurring_tasks USING btree (static);

CREATE UNIQUE INDEX index_solid_queue_scheduled_executions_on_job_id ON public.solid_queue_scheduled_executions USING btree (job_id);

CREATE INDEX index_solid_queue_semaphores_on_expires_at ON public.solid_queue_semaphores USING btree (expires_at);

CREATE UNIQUE INDEX index_solid_queue_semaphores_on_key ON public.solid_queue_semaphores USING btree (key);

CREATE INDEX index_solid_queue_semaphores_on_key_and_value ON public.solid_queue_semaphores USING btree (key, value);

CREATE INDEX index_task_status_events_on_task_id ON public.task_status_events USING btree (task_id);

CREATE INDEX index_task_status_events_on_task_id_and_created_at ON public.task_status_events USING btree (task_id, created_at);

CREATE INDEX index_tasks_on_project_id ON public.tasks USING btree (project_id);

CREATE INDEX index_tasks_on_project_id_and_status ON public.tasks USING btree (project_id, status);

CREATE INDEX index_tasks_on_project_status_board_position ON public.tasks USING btree (project_id, status, board_position);

CREATE INDEX index_tasks_on_project_status_option_id ON public.tasks USING btree (project_status_option_id);

CREATE INDEX index_tasks_on_source_memo_id ON public.tasks USING btree (source_memo_id);

CREATE INDEX index_tasks_on_user_id ON public.tasks USING btree (user_id);

CREATE INDEX index_tasks_on_user_id_and_created_at ON public.tasks USING btree (user_id, created_at);

CREATE INDEX index_tasks_on_user_id_and_status_and_created_at ON public.tasks USING btree (user_id, status, created_at);

CREATE INDEX index_tasks_pending_reminders ON public.tasks USING btree (scheduled_at) WHERE ((reminder_sent_at IS NULL) AND (scheduled_at IS NOT NULL));

CREATE UNIQUE INDEX index_users_on_email ON public.users USING btree (email);

CREATE UNIQUE INDEX index_users_on_lower_username ON public.users USING btree (lower(username));

CREATE UNIQUE INDEX index_users_on_public_id ON public.users USING btree (public_id);

CREATE UNIQUE INDEX index_users_on_supabase_id ON public.users USING btree (supabase_id);

ALTER TABLE ONLY public.tasks
    ADD CONSTRAINT fk_rails_02e851e3b7 FOREIGN KEY (project_id) REFERENCES public.projects(id);

ALTER TABLE ONLY public.bot_passkey_credentials
    ADD CONSTRAINT fk_rails_0eb73ba613 FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.channel_invites
    ADD CONSTRAINT fk_rails_1883f114b8 FOREIGN KEY (created_by_id) REFERENCES public.users(id);

ALTER TABLE ONLY public.project_memberships
    ADD CONSTRAINT fk_rails_18b611e244 FOREIGN KEY (project_id) REFERENCES public.projects(id);

ALTER TABLE ONLY public.memos
    ADD CONSTRAINT fk_rails_19a8ed6edf FOREIGN KEY (project_id) REFERENCES public.projects(id);

ALTER TABLE ONLY public.channel_suggestion_rejections
    ADD CONSTRAINT fk_rails_20961423e5 FOREIGN KEY (channel_id) REFERENCES public.channels(id);

ALTER TABLE ONLY public.calendar_event_participants
    ADD CONSTRAINT fk_rails_27ed948f4a FOREIGN KEY (calendar_event_id) REFERENCES public.calendar_events(id);

ALTER TABLE ONLY public.documents
    ADD CONSTRAINT fk_rails_2be0318c46 FOREIGN KEY (user_id) REFERENCES public.users(id);

ALTER TABLE ONLY public.project_invites
    ADD CONSTRAINT fk_rails_2f64358d12 FOREIGN KEY (created_by_id) REFERENCES public.users(id);

ALTER TABLE ONLY public.calendar_events
    ADD CONSTRAINT fk_rails_3102eff076 FOREIGN KEY (calendar_list_id) REFERENCES public.calendar_lists(id);

ALTER TABLE ONLY public.solid_queue_recurring_executions
    ADD CONSTRAINT fk_rails_318a5533ed FOREIGN KEY (job_id) REFERENCES public.solid_queue_jobs(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.solid_queue_failed_executions
    ADD CONSTRAINT fk_rails_39bbc7a631 FOREIGN KEY (job_id) REFERENCES public.solid_queue_jobs(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.focus_sessions
    ADD CONSTRAINT fk_rails_40b8c358f1 FOREIGN KEY (task_id) REFERENCES public.tasks(id);

ALTER TABLE ONLY public.push_subscriptions
    ADD CONSTRAINT fk_rails_43d43720fc FOREIGN KEY (user_id) REFERENCES public.users(id);

ALTER TABLE ONLY public.solid_queue_blocked_executions
    ADD CONSTRAINT fk_rails_4cd34e2228 FOREIGN KEY (job_id) REFERENCES public.solid_queue_jobs(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.tasks
    ADD CONSTRAINT fk_rails_4d2a9e4d7e FOREIGN KEY (user_id) REFERENCES public.users(id);

ALTER TABLE ONLY public.journal_entries
    ADD CONSTRAINT fk_rails_4ea185c6f0 FOREIGN KEY (user_id) REFERENCES public.users(id);

ALTER TABLE ONLY public.documents
    ADD CONSTRAINT fk_rails_55cfc1b0e0 FOREIGN KEY (project_id) REFERENCES public.projects(id);

ALTER TABLE ONLY public.google_calendar_connections
    ADD CONSTRAINT fk_rails_5eed7b695c FOREIGN KEY (user_id) REFERENCES public.users(id);

ALTER TABLE ONLY public.focus_sessions
    ADD CONSTRAINT fk_rails_620bc421fe FOREIGN KEY (channel_id) REFERENCES public.channels(id);

ALTER TABLE ONLY public.follows
    ADD CONSTRAINT fk_rails_622d34a301 FOREIGN KEY (follower_id) REFERENCES public.users(id);

ALTER TABLE ONLY public.memo_channels
    ADD CONSTRAINT fk_rails_752c941ac0 FOREIGN KEY (memo_id) REFERENCES public.memos(id);

ALTER TABLE ONLY public.channel_suggestion_rejections
    ADD CONSTRAINT fk_rails_7c4f45f699 FOREIGN KEY (memo_id) REFERENCES public.memos(id);

ALTER TABLE ONLY public.project_status_options
    ADD CONSTRAINT fk_rails_7eb692fb67 FOREIGN KEY (project_id) REFERENCES public.projects(id);

ALTER TABLE ONLY public.memos
    ADD CONSTRAINT fk_rails_810c7371c7 FOREIGN KEY (user_id) REFERENCES public.users(id);

ALTER TABLE ONLY public.solid_queue_ready_executions
    ADD CONSTRAINT fk_rails_81fcbd66af FOREIGN KEY (job_id) REFERENCES public.solid_queue_jobs(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.calendar_lists
    ADD CONSTRAINT fk_rails_8295da816a FOREIGN KEY (user_id) REFERENCES public.users(id);

ALTER TABLE ONLY public.focus_sessions
    ADD CONSTRAINT fk_rails_84235ff9b7 FOREIGN KEY (user_id) REFERENCES public.users(id);

ALTER TABLE ONLY public.project_memberships
    ADD CONSTRAINT fk_rails_86b046ec96 FOREIGN KEY (user_id) REFERENCES public.users(id);

ALTER TABLE ONLY public.task_status_events
    ADD CONSTRAINT fk_rails_882ceb9435 FOREIGN KEY (task_id) REFERENCES public.tasks(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.channel_memberships
    ADD CONSTRAINT fk_rails_9137cf413f FOREIGN KEY (channel_id) REFERENCES public.channels(id);

ALTER TABLE ONLY public.calendar_events
    ADD CONSTRAINT fk_rails_930e3c0bf4 FOREIGN KEY (user_id) REFERENCES public.users(id);

ALTER TABLE ONLY public.solid_queue_claimed_executions
    ADD CONSTRAINT fk_rails_9cfe4d4944 FOREIGN KEY (job_id) REFERENCES public.solid_queue_jobs(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.bot_passkey_accounts
    ADD CONSTRAINT fk_rails_a88ff53e85 FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.follows
    ADD CONSTRAINT fk_rails_a8faf414f1 FOREIGN KEY (followee_id) REFERENCES public.users(id);

ALTER TABLE ONLY public.channel_invites
    ADD CONSTRAINT fk_rails_ada9d75900 FOREIGN KEY (channel_id) REFERENCES public.channels(id);

ALTER TABLE ONLY public.calendar_event_participants
    ADD CONSTRAINT fk_rails_afbcf79663 FOREIGN KEY (user_id) REFERENCES public.users(id);

ALTER TABLE ONLY public.notifications
    ADD CONSTRAINT fk_rails_b080fb4855 FOREIGN KEY (user_id) REFERENCES public.users(id);

ALTER TABLE ONLY public.project_invites
    ADD CONSTRAINT fk_rails_b13a3ff9df FOREIGN KEY (project_id) REFERENCES public.projects(id);

ALTER TABLE ONLY public.projects
    ADD CONSTRAINT fk_rails_b872a6760a FOREIGN KEY (user_id) REFERENCES public.users(id);

ALTER TABLE ONLY public.memo_channels
    ADD CONSTRAINT fk_rails_b9ff78f719 FOREIGN KEY (channel_id) REFERENCES public.channels(id);

ALTER TABLE ONLY public.solid_queue_scheduled_executions
    ADD CONSTRAINT fk_rails_c4316f352d FOREIGN KEY (job_id) REFERENCES public.solid_queue_jobs(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.documents
    ADD CONSTRAINT fk_rails_c6bc157864 FOREIGN KEY (source_task_id) REFERENCES public.tasks(id);

ALTER TABLE ONLY public.tasks
    ADD CONSTRAINT fk_rails_c74aa9cdc1 FOREIGN KEY (source_memo_id) REFERENCES public.memos(id);

ALTER TABLE ONLY public.memo_comments
    ADD CONSTRAINT fk_rails_c99a91d897 FOREIGN KEY (author_id) REFERENCES public.users(id);

ALTER TABLE ONLY public.memo_shares
    ADD CONSTRAINT fk_rails_d73d5e4354 FOREIGN KEY (user_id) REFERENCES public.users(id);

ALTER TABLE ONLY public.channels
    ADD CONSTRAINT fk_rails_e3493648f1 FOREIGN KEY (user_id) REFERENCES public.users(id);

ALTER TABLE ONLY public.memo_comments
    ADD CONSTRAINT fk_rails_eee6bd3bba FOREIGN KEY (memo_id) REFERENCES public.memos(id);

ALTER TABLE ONLY public.tasks
    ADD CONSTRAINT fk_rails_f53e7a2be5 FOREIGN KEY (project_status_option_id) REFERENCES public.project_status_options(id);

ALTER TABLE ONLY public.memo_shares
    ADD CONSTRAINT fk_rails_f64c45b729 FOREIGN KEY (memo_id) REFERENCES public.memos(id);

ALTER TABLE ONLY public.channel_memberships
    ADD CONSTRAINT fk_rails_f94322d8e0 FOREIGN KEY (user_id) REFERENCES public.users(id);

-- Do not leak pg_dump's session settings into callers (authz seed SQL, etc.).
RESET search_path;
SET row_security = on;
SET check_function_bodies = on;

-- final empty-database structure; policies/functions/grants are installed by the production chain.
CREATE TABLE public.bot_style_settings (
    user_id bigint PRIMARY KEY REFERENCES public.users(id) ON DELETE CASCADE,
    style_document_id bigint REFERENCES public.documents(id) ON DELETE SET NULL,
    metrics_sheet_id bigint REFERENCES public.documents(id) ON DELETE SET NULL,
    updated_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL
);

-- The owner stays on calendar_lists. One additional seat per list.
CREATE TABLE public.calendar_list_memberships (
    calendar_list_id bigint NOT NULL REFERENCES public.calendar_lists(id) ON DELETE CASCADE,
    user_id bigint NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (calendar_list_id, user_id),
    UNIQUE (calendar_list_id)
);
CREATE INDEX calendar_list_memberships_user_idx ON public.calendar_list_memberships (user_id);

CREATE TABLE public.calendar_list_invites (
    calendar_list_id bigint PRIMARY KEY REFERENCES public.calendar_lists(id) ON DELETE CASCADE,
    created_by_id bigint NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    token text NOT NULL UNIQUE,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.memos
    ADD COLUMN calendar_list_id bigint,
    ADD COLUMN calendar_event_id bigint,
    ADD CONSTRAINT memos_calendar_list_fk FOREIGN KEY (calendar_list_id) REFERENCES public.calendar_lists(id) ON DELETE SET NULL,
    ADD CONSTRAINT memos_calendar_event_fk FOREIGN KEY (calendar_event_id) REFERENCES public.calendar_events(id) ON DELETE SET NULL,
    ADD CONSTRAINT memos_one_calendar_target CHECK (calendar_list_id IS NULL OR calendar_event_id IS NULL);

CREATE INDEX memos_by_calendar_list ON public.memos (calendar_list_id, created_at DESC, id DESC)
    WHERE calendar_list_id IS NOT NULL;
CREATE INDEX memos_by_calendar_event ON public.memos (calendar_event_id, created_at DESC, id DESC)
    WHERE calendar_event_id IS NOT NULL;

ALTER TABLE public.calendar_events
    ADD COLUMN registration_enabled boolean NOT NULL DEFAULT false,
    ADD COLUMN public_slug text,
    ADD COLUMN capacity integer,
    ADD COLUMN location text NOT NULL DEFAULT '',
    ADD COLUMN online_url text NOT NULL DEFAULT '',
    ADD CONSTRAINT calendar_events_public_slug_key UNIQUE (public_slug),
    ADD CONSTRAINT calendar_events_capacity_check CHECK (capacity >= 1),
    ADD CONSTRAINT calendar_events_online_url_check CHECK (online_url = '' OR online_url ~ '^https://[^[:space:]]+$'),
    ADD CONSTRAINT calendar_events_public_slug_check CHECK (NOT registration_enabled OR public_slug IS NOT NULL);

CREATE TABLE public.calendar_event_registrations (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    calendar_event_id bigint NOT NULL REFERENCES public.calendar_events(id) ON DELETE CASCADE,
    user_id bigint NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    status text NOT NULL DEFAULT 'registered' CHECK (status IN ('registered', 'canceled')),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (calendar_event_id, user_id)
);
CREATE INDEX calendar_event_registered_idx ON public.calendar_event_registrations (calendar_event_id, updated_at)
    WHERE status = 'registered';
CREATE INDEX calendar_event_registrations_user_idx ON public.calendar_event_registrations (user_id);

ALTER TABLE public.channels
    ADD COLUMN visibility text NOT NULL DEFAULT 'invite_only',
    ADD CONSTRAINT channels_visibility_check CHECK (visibility IN ('invite_only', 'open'));

ALTER TABLE public.documents
  ADD COLUMN protection_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN excerpt_ciphertext text,
  ADD COLUMN protection_key_version smallint,
  ADD COLUMN protected_at timestamptz;
ALTER TABLE public.memos
  ADD COLUMN protection_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN protection_label text,
  ADD COLUMN memo_text_ciphertext text,
  ADD COLUMN protection_key_version smallint,
  ADD COLUMN protected_at timestamptz;

ALTER TABLE public.tasks
  ADD COLUMN source_memo_text_redacted boolean NOT NULL DEFAULT false;

ALTER TABLE public.documents ADD CONSTRAINT documents_protection_check CHECK (
      (NOT protection_enabled AND excerpt_ciphertext IS NULL AND protection_key_version IS NULL AND protected_at IS NULL)
      OR (protection_enabled AND excerpt='' AND coalesce(excerpt_ciphertext,'')<>'' AND protection_key_version IS NOT NULL
        AND protected_at IS NOT NULL AND content_format='page' AND publication_status='draft'));
ALTER TABLE public.memos ADD CONSTRAINT memos_protection_check CHECK (
      (NOT protection_enabled AND memo_text_ciphertext IS NULL AND protection_label IS NULL AND protection_key_version IS NULL AND protected_at IS NULL)
      OR (protection_enabled AND memo_text='' AND ai_suggestion='{}'::jsonb AND coalesce(memo_text_ciphertext,'')<>''
        AND protection_key_version IS NOT NULL AND protected_at IS NOT NULL
        AND char_length(btrim(coalesce(protection_label,''))) BETWEEN 1 AND 60
        AND calendar_list_id IS NULL AND calendar_event_id IS NULL));
