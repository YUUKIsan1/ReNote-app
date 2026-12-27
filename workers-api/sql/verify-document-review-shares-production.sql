-- Read-only catalog verification. Every check must be true.
BEGIN READ ONLY;
WITH expected(table_name,columns) AS (VALUES
  ('document_review_shares',ARRAY['id','document_id','user_id','share_slug','is_active','allow_comments','expires_at','created_at','updated_at']),
  ('document_review_comments',ARRAY['id','share_id','document_id','section_key','section_excerpt','author_user_id','author_name','body','status','resolved_at','created_at'])
), checks AS (
  SELECT table_name||': columns' AS check_name,
    columns=(SELECT array_agg(column_name::text ORDER BY ordinal_position) FROM information_schema.columns c WHERE c.table_schema='public' AND c.table_name=e.table_name) AS ok FROM expected e
  UNION ALL
  SELECT table_name||': identity',EXISTS(SELECT 1 FROM information_schema.columns c WHERE c.table_schema='public' AND c.table_name=e.table_name AND column_name='id' AND identity_generation='ALWAYS' AND data_type='bigint') FROM expected e
  UNION ALL
  SELECT table_name||': RLS/FORCE',COALESCE((SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE oid=to_regclass('public.'||table_name)),false) FROM expected
  UNION ALL
  SELECT table_name||': bot restrictive read policy',EXISTS(SELECT 1 FROM pg_policies p WHERE p.schemaname='public' AND p.tablename=e.table_name AND p.policyname='review_no_bot_read' AND p.permissive='RESTRICTIVE' AND p.cmd='SELECT' AND p.qual LIKE '%renote.bot_request_actor%') FROM expected e
  UNION ALL
  SELECT 'shares: active unique index',EXISTS(SELECT 1 FROM pg_index WHERE indrelid='public.document_review_shares'::regclass AND indisunique AND pg_get_expr(indpred,indrelid)='is_active')
  UNION ALL
  SELECT 'shares: slug unique and format checks',(SELECT count(*)=2 FROM pg_constraint WHERE conrelid='public.document_review_shares'::regclass AND ((contype='u' AND pg_get_constraintdef(oid) LIKE '%share_slug%') OR (contype='c' AND pg_get_constraintdef(oid) LIKE '%[A-Za-z0-9]{24}%')))
  UNION ALL
  SELECT 'shares: owner and document cascade FKs',(SELECT count(*)=2 FROM pg_constraint WHERE conrelid='public.document_review_shares'::regclass AND contype='f' AND confdeltype='c')
  UNION ALL
  SELECT 'comments: cascade and author set null FKs',(SELECT count(*)=3 AND count(*) FILTER(WHERE confdeltype='c')=2 AND count(*) FILTER(WHERE confdeltype='n')=1 FROM pg_constraint WHERE conrelid='public.document_review_comments'::regclass AND contype='f')
  UNION ALL
  SELECT 'comments: validation checks',(SELECT count(*)=6 AND bool_and(convalidated) FROM pg_constraint WHERE conrelid='public.document_review_comments'::regclass AND contype='c')
  UNION ALL
  SELECT 'comments: owner and guest name limits',EXISTS(SELECT 1 FROM pg_constraint
    WHERE conrelid='public.document_review_comments'::regclass AND conname='document_review_comments_author_name_check'
    AND convalidated AND pg_get_constraintdef(oid) LIKE '%author_user_id IS NULL%THEN 40%ELSE 80%')
  UNION ALL
  SELECT 'comments: erase profile name on withdrawal',EXISTS(SELECT 1 FROM pg_trigger t JOIN pg_proc p ON p.oid=t.tgfoid
    WHERE t.tgrelid='public.document_review_comments'::regclass AND t.tgname='anonymize_document_review_author'
      AND t.tgenabled='O' AND t.tgtype=19 AND NOT p.prosecdef AND p.proconfig @> ARRAY['search_path=pg_catalog']
      AND p.prosrc LIKE '%NEW.author_name%退会したユーザー%')
  UNION ALL
  SELECT 'comments: document order and share indexes',(SELECT count(*)=2 FROM pg_indexes WHERE schemaname='public' AND tablename='document_review_comments' AND (indexdef LIKE '%(document_id, created_at, id)%' OR indexdef LIKE '%(share_id)%'))
  UNION ALL
  SELECT 'shares: active document guard',EXISTS(SELECT 1 FROM pg_trigger t JOIN pg_proc p ON p.oid=t.tgfoid WHERE t.tgrelid='public.document_review_shares'::regclass AND t.tgname='guard_document_review_share' AND t.tgenabled='O' AND (t.tgtype & 23)=23 AND p.prosrc LIKE '%protection_enabled%' AND p.prosrc LIKE '%content_format%' AND p.prosrc LIKE '%FOR UPDATE%')
  UNION ALL
  SELECT 'protection: original and review copies cleared',(SELECT prosrc LIKE '%document_revisions%' AND prosrc LIKE '%bot_requests%' AND prosrc LIKE '%idempotency_keys%' AND prosrc LIKE '%public.memos%' AND prosrc LIKE '%UPDATE public.document_review_shares SET is_active=false%' AND prosrc LIKE '%DELETE FROM public.document_review_comments%' FROM pg_proc WHERE oid='public.clear_protected_content_copies()'::regprocedure)
  UNION ALL
  SELECT 'protection: document trigger retained',EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid='public.documents'::regclass AND tgname='clear_protected_document' AND tgenabled='O' AND tgfoid='public.clear_protected_content_copies()'::regprocedure)
  UNION ALL
  SELECT 'functions: definer safe settings',(SELECT count(*)=2 AND bool_and(prosecdef AND proconfig @> ARRAY['search_path=pg_catalog','row_security=off']) FROM pg_proc WHERE oid IN ('public.clear_protected_content_copies()'::regprocedure,'public.guard_document_review_share()'::regprocedure))
)
SELECT check_name,COALESCE(ok,false) AS ok FROM checks ORDER BY check_name;

WITH roles AS (SELECT oid,rolname FROM pg_roles WHERE rolname IN ('anon','authenticated','service_role','workers_reader','renote_prod_workers_reader','renote_workers_writer','renote_prod_workers_writer')),
cols AS (SELECT a.attrelid,a.attnum,a.attname,c.relname FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid WHERE a.attrelid IN ('public.document_review_shares'::regclass,'public.document_review_comments'::regclass) AND a.attnum>0 AND NOT a.attisdropped),
checks AS (
 SELECT r.rolname||': column privileges' AS check_name,bool_and(
   has_column_privilege(r.oid,c.attrelid,c.attnum,'SELECT')=(r.rolname NOT IN ('anon','authenticated','service_role')) AND
   has_column_privilege(r.oid,c.attrelid,c.attnum,'INSERT')=(r.rolname IN ('renote_workers_writer','renote_prod_workers_writer') AND CASE WHEN c.relname='document_review_shares' THEN c.attname IN ('document_id','user_id','share_slug','allow_comments','expires_at') ELSE c.attname IN ('share_id','document_id','section_key','section_excerpt','author_user_id','author_name','body') END) AND
   has_column_privilege(r.oid,c.attrelid,c.attnum,'UPDATE')=(r.rolname IN ('renote_workers_writer','renote_prod_workers_writer') AND CASE WHEN c.relname='document_review_shares' THEN c.attname IN ('is_active','allow_comments','expires_at','updated_at') ELSE c.attname IN ('status','resolved_at') END)
 ) AS ok FROM roles r CROSS JOIN cols c GROUP BY r.rolname
 UNION ALL
 SELECT r.rolname||': delete privileges',NOT has_table_privilege(r.oid,'public.document_review_shares','DELETE') AND has_table_privilege(r.oid,'public.document_review_comments','DELETE')=(r.rolname IN ('renote_workers_writer','renote_prod_workers_writer')) FROM roles r
 UNION ALL
 SELECT r.rolname||': sequence privileges',NOT has_sequence_privilege(r.oid,'public.document_review_shares_id_seq','USAGE,SELECT,UPDATE') AND NOT has_sequence_privilege(r.oid,'public.document_review_comments_id_seq','USAGE,SELECT,UPDATE') FROM roles r
 UNION ALL
 SELECT r.rolname||': no function execute',NOT has_function_privilege(r.oid,'public.clear_protected_content_copies()','EXECUTE') AND NOT has_function_privilege(r.oid,'public.guard_document_review_share()','EXECUTE') AND NOT has_function_privilege(r.oid,'public.anonymize_document_review_author()','EXECUTE') FROM roles r
 UNION ALL
 SELECT 'PUBLIC: no table column sequence or function grants',NOT EXISTS(
   SELECT 1 FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) a WHERE c.oid IN ('public.document_review_shares'::regclass,'public.document_review_comments'::regclass,'public.document_review_shares_id_seq'::regclass,'public.document_review_comments_id_seq'::regclass) AND a.grantee=0
   UNION ALL SELECT 1 FROM cols c JOIN pg_attribute at ON at.attrelid=c.attrelid AND at.attnum=c.attnum CROSS JOIN LATERAL aclexplode(at.attacl) a WHERE a.grantee=0
   UNION ALL SELECT 1 FROM pg_proc p CROSS JOIN LATERAL aclexplode(p.proacl) a WHERE p.oid IN ('public.clear_protected_content_copies()'::regprocedure,'public.guard_document_review_share()'::regprocedure,'public.anonymize_document_review_author()'::regprocedure) AND a.grantee=0
 )
)
SELECT check_name,COALESCE(ok,false) AS ok FROM checks ORDER BY check_name;
COMMIT;
