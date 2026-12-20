-- Production-dedicated Workers logins. Apply with owner-local
-- RENOTE_PRODUCTION_ADMIN_DATABASE_URL only. Set passwords afterwards
-- with ALTER ROLE; do not put passwords, connection strings, or resource IDs here.
-- Staging workers_reader / renote_workers_writer are intentionally not reused.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'renote_prod_workers_reader') THEN
    CREATE ROLE renote_prod_workers_reader
      LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'renote_prod_workers_writer') THEN
    CREATE ROLE renote_prod_workers_writer
      LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_roles
    WHERE rolname IN ('renote_prod_workers_reader', 'renote_prod_workers_writer')
      AND (
        rolsuper
        OR rolcreatedb
        OR rolcreaterole
        OR rolinherit
        OR rolreplication
        OR rolbypassrls
        OR NOT rolcanlogin
      )
  ) THEN
    RAISE EXCEPTION 'production workers roles must be LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS';
  END IF;
END
$$;
