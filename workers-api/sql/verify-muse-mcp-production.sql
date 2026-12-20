-- Read-only readiness. Owner runs after the complete SQL chain, before opt-in.
-- Returns only booleans, never user/connection/request IDs or stored payloads.
WITH writers AS (
  SELECT oid,rolname FROM pg_roles WHERE rolname IN ('renote_workers_writer','renote_prod_workers_writer')
), helper AS (
  SELECT p.* FROM pg_proc p WHERE p.oid=to_regprocedure('public.prepare_bot_request_creation()')
)
SELECT
  EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid=to_regclass('public.bot_connections') AND conname='bot_connections_scopes_check'
    AND convalidated AND position('documents:read' IN pg_get_constraintdef(oid))>0
    AND position('bot_requests:create' IN pg_get_constraintdef(oid))>0) AS scope_storage_ready,
  (EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid=to_regclass('public.bot_requests') AND conname='bot_requests_assignee_slot_check'
    AND convalidated AND position('muse' IN pg_get_constraintdef(oid))>0)
   AND EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid=to_regclass('public.bot_assignee_routes') AND conname='bot_assignee_routes_slot_check'
    AND convalidated AND position('muse' IN pg_get_constraintdef(oid))>0)) AS muse_slot_ready,
  (EXISTS(SELECT 1 FROM pg_attribute WHERE attrelid=to_regclass('public.bot_requests') AND attname='requester_connection_id'
    AND atttypid='uuid'::regtype AND NOT attisdropped)
   AND EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid=to_regclass('public.bot_requests') AND conname='bot_requests_requester_check' AND convalidated AND position('source_snapshot' IN pg_get_constraintdef(oid))>0)) AS sender_storage_ready,
  (EXISTS(SELECT 1 FROM writers) AND NOT EXISTS(SELECT 1 FROM writers w
    WHERE NOT has_column_privilege(w.rolname,'public.bot_requests','requester_connection_id','INSERT')
      OR has_column_privilege(w.rolname,'public.bot_requests','requester_connection_id','UPDATE')
      OR NOT EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='bot_requests'
        AND policyname=w.rolname||'_requests_requester' AND permissive='RESTRICTIVE' AND cmd='INSERT'))) AS sender_permissions_ready,
  COALESCE((SELECT prosecdef AND pronargs=0 AND prorettype='boolean'::regtype
    AND proconfig @> ARRAY['search_path=pg_catalog']::text[] FROM helper),false) AS helper_definition_ready,
  COALESCE((SELECT NOT t.relforcerowsecurity AND (h.proowner=t.relowner OR r.rolbypassrls OR r.rolsuper)
    FROM helper h JOIN pg_roles r ON r.oid=h.proowner
      JOIN pg_class t ON t.oid=to_regclass('public.bot_requests')),false) AS helper_owner_ready,
  (EXISTS(SELECT 1 FROM helper) AND EXISTS(SELECT 1 FROM writers)
   AND NOT EXISTS(SELECT 1 FROM writers w CROSS JOIN helper h WHERE NOT has_function_privilege(w.oid,h.oid,'EXECUTE'))
   AND NOT EXISTS(SELECT 1 FROM pg_roles r CROSS JOIN helper h
      WHERE r.rolname IN ('anon','authenticated','service_role','workers_reader','renote_prod_workers_reader')
        AND has_function_privilege(r.oid,h.oid,'EXECUTE'))
   AND NOT EXISTS(SELECT 1 FROM helper h CROSS JOIN LATERAL aclexplode(coalesce(h.proacl,acldefault('f',h.proowner))) a
      WHERE a.grantee=0 AND a.privilege_type='EXECUTE')) AS helper_permissions_ready;
