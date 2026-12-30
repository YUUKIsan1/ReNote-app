-- Read only. All checks must return true before enabling context packs.
SELECT
  EXISTS (SELECT FROM pg_constraint WHERE conrelid='public.bot_connections'::regclass
    AND conname='bot_connections_scopes_check' AND convalidated
    AND pg_get_constraintdef(oid) LIKE '%context:read%' AND pg_get_constraintdef(oid) LIKE '%documents:append%') AS scopes_ready,
  EXISTS (SELECT FROM pg_constraint WHERE conrelid='public.bot_requests'::regclass
    AND conname='bot_requests_context_documents_check' AND convalidated
    AND pg_get_constraintdef(oid) LIKE '%reference_document_ids%') AS references_ready,
  EXISTS (SELECT FROM pg_policies WHERE schemaname='public' AND tablename='bot_requests'
    AND policyname='context_attachments_guard' AND permissive='RESTRICTIVE' AND cmd='INSERT') AS browser_only_attachments,
  EXISTS (SELECT FROM pg_policies WHERE schemaname='public' AND tablename='bot_style_settings'
    AND policyname='style_read_guard' AND permissive='RESTRICTIVE' AND qual LIKE '%context:read%') AS style_ready,
  NOT EXISTS (SELECT FROM pg_roles WHERE rolname IN ('anon','authenticated','service_role','workers_reader','renote_prod_workers_reader')
    AND has_column_privilege(rolname,'public.bot_requests','reference_document_ids','SELECT,INSERT,UPDATE')) AS private_references,
  EXISTS (SELECT FROM pg_roles WHERE rolname IN ('renote_workers_writer','renote_prod_workers_writer'))
    AND NOT EXISTS (SELECT FROM pg_roles WHERE rolname IN ('renote_workers_writer','renote_prod_workers_writer')
    AND (NOT has_column_privilege(rolname,'public.bot_requests','reference_document_ids','SELECT')
      OR NOT has_column_privilege(rolname,'public.bot_requests','reference_document_ids','INSERT')
      OR has_column_privilege(rolname,'public.bot_requests','reference_document_ids','UPDATE')
      OR NOT has_column_privilege(rolname,'public.documents','source_task_id','INSERT'))) AS writer_ready;
