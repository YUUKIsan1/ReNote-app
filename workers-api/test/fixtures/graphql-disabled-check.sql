-- Read-only GraphQL gate for hosted Supabase. Do not DROP or re-own managed schemas.
-- Empty namespaces and the exact official disabled placeholder are harmless.
-- Source: supabase/postgres 20220404205710_pg_graphql-on-by-default.sql.
-- Whitespace-normalized placeholder SHA-256:
-- 5a5a0d33767d2f238cba56551d9a9cccd8299228e1113cf21a44ab6932e78935
DO $graphql_disabled_check$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_extension WHERE extname='pg_graphql') THEN
    RAISE EXCEPTION 'Disable pg_graphql extension with RESTRICT before bootstrap; retain managed schemas';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname IN ('graphql','graphql_public')
      AND c.relkind IN ('r','p','v','m','f','S')
  ) THEN
    RAISE EXCEPTION 'Unexpected relation in managed GraphQL schemas; review before bootstrap';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace
    JOIN pg_catalog.pg_language l ON l.oid=p.prolang
    WHERE n.nspname IN ('graphql','graphql_public')
      AND (
        n.nspname='graphql_public' AND p.proname='graphql'
        AND p.prokind='f' AND l.lanname='plpgsql'
        AND NOT p.prosecdef AND NOT p.proretset AND NOT p.proisstrict
        AND p.prorettype='pg_catalog.jsonb'::pg_catalog.regtype
        AND p.proargtypes='25 25 3802 3802'::pg_catalog.oidvector
        AND p.pronargs=4 AND p.pronargdefaults=4
        AND p.proallargtypes IS NULL AND p.proargmodes IS NULL
        AND p.proconfig IS NULL AND p.prosupport=0
        AND pg_catalog.regexp_replace(pg_catalog.pg_get_expr(p.proargdefaults,0), '[[:space:]]+', '', 'g')
          = 'NULL::text,NULL::text,NULL::jsonb,NULL::jsonb'
        AND pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
          pg_catalog.regexp_replace(p.prosrc,'[[:space:]]+','','g'),'UTF8')),'hex')
          = '5a5a0d33767d2f238cba56551d9a9cccd8299228e1113cf21a44ab6932e78935'
      ) IS NOT TRUE
  ) THEN
    RAISE EXCEPTION 'Unknown or active GraphQL routine remains; share routine metadata/body hash, not function text';
  END IF;
END $graphql_disabled_check$;
