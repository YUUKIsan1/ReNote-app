-- READ ONLY. Metadata and hashes only: no application rows or function bodies.
-- Run the whole file, with the same PostgreSQL major/client as the CI reference.
-- Differences require owner review; this query never repairs/drops an object.
BEGIN READ ONLY;
SET LOCAL search_path = pg_catalog, public;
WITH RECURSIVE role_scope(oid) AS (
  SELECT oid FROM pg_roles WHERE rolname IN ('anon','authenticated','service_role',
    'workers_reader','renote_workers_writer','renote_prod_workers_reader','renote_prod_workers_writer',
    'renote_audit_purge_owner','renote_audit_scheduler','renote_bot_oauth_audit_owner')
  UNION
  -- Include parents AND descendants: an unexpected child can SET ROLE into
  -- a maintenance owner even if the owner itself has no parent memberships.
  SELECT CASE WHEN m.member=s.oid THEN m.roleid ELSE m.member END
  FROM pg_auth_members m JOIN role_scope s ON m.member=s.oid OR m.roleid=s.oid
), objects AS (
  SELECT 'relation' AS kind, c.oid::regclass::text AS name,
    jsonb_build_object('relkind',c.relkind,'relrowsecurity',c.relrowsecurity,
      'relforcerowsecurity',c.relforcerowsecurity,'persistence',c.relpersistence,
      'replica_identity',c.relreplident,'options',c.reloptions) AS definition
  FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
  WHERE n.nspname='public' AND c.relkind IN ('r','p','v','m','S','f')
  UNION ALL
  SELECT 'column', c.oid::regclass::text||'.'||a.attname,
    jsonb_build_object('ordinal',a.attnum,'type',format_type(a.atttypid,a.atttypmod),
      'not_null',a.attnotnull,'default',pg_get_expr(d.adbin,d.adrelid),
      'identity',a.attidentity,'generated',a.attgenerated,'collation',co.collname,'storage',a.attstorage)
  FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid
  JOIN pg_namespace n ON n.oid=c.relnamespace
  LEFT JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum
  LEFT JOIN pg_collation co ON co.oid=a.attcollation
  WHERE n.nspname='public' AND c.relkind IN ('r','p','v','m','f') AND a.attnum>0 AND NOT a.attisdropped
  UNION ALL
  SELECT 'constraint', c.conrelid::regclass::text||'.'||c.conname,
    jsonb_build_object('definition',pg_get_constraintdef(c.oid,true),'validated',c.convalidated,
      'deferrable',c.condeferrable,'initially_deferred',c.condeferred)
  FROM pg_constraint c JOIN pg_namespace n ON n.oid=c.connamespace WHERE n.nspname='public'
  UNION ALL
  SELECT 'index', i.indexrelid::regclass::text,
    jsonb_build_object('definition',pg_get_indexdef(i.indexrelid),'valid',i.indisvalid,
      'ready',i.indisready,'replica_identity',i.indisreplident)
  FROM pg_index i JOIN pg_class c ON c.oid=i.indrelid
  JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public'
  UNION ALL
  SELECT 'sequence', s.seqrelid::regclass::text,
    jsonb_build_object('type',format_type(s.seqtypid,NULL),'start',s.seqstart,'increment',s.seqincrement,
      'max',s.seqmax,'min',s.seqmin,'cache',s.seqcache,'cycle',s.seqcycle,'owned_by',
      (SELECT jsonb_agg(jsonb_build_object('relation',d.refobjid::regclass::text,'column_number',d.refobjsubid,'dependency',d.deptype) ORDER BY d.refobjid::regclass::text,d.refobjsubid)
       FROM pg_depend d WHERE d.classid='pg_class'::regclass AND d.objid=s.seqrelid AND d.refclassid='pg_class'::regclass AND d.deptype IN ('a','i')))
  FROM pg_sequence s JOIN pg_class c ON c.oid=s.seqrelid
  JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public'
  UNION ALL
  SELECT 'policy', p.polrelid::regclass::text||'.'||p.polname,
    jsonb_build_object('command',p.polcmd,'permissive',p.polpermissive,'roles',
      (SELECT jsonb_agg(CASE WHEN x=0 THEN 'PUBLIC' ELSE x::regrole::text END ORDER BY CASE WHEN x=0 THEN 'PUBLIC' ELSE x::regrole::text END) FROM unnest(p.polroles) x),
      'using',pg_get_expr(p.polqual,p.polrelid),'with_check',pg_get_expr(p.polwithcheck,p.polrelid))
  FROM pg_policy p JOIN pg_class c ON c.oid=p.polrelid
  JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public'
  UNION ALL
  SELECT 'function', p.oid::regprocedure::text,
    jsonb_build_object('language',(SELECT lanname FROM pg_language WHERE oid=p.prolang),
      'security_definer',p.prosecdef,'strict',p.proisstrict,'volatility',p.provolatile,
      'parallel',p.proparallel,'leakproof',p.proleakproof,'result',pg_get_function_result(p.oid),
      'definition_hash',md5(pg_get_functiondef(p.oid)))
  FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
  WHERE n.nspname='public' AND p.prokind IN ('f','p')
  UNION ALL
  SELECT 'view', c.oid::regclass::text,jsonb_build_object('definition',pg_get_viewdef(c.oid,true))
  FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN ('v','m')
  UNION ALL
  SELECT 'trigger', t.tgrelid::regclass::text||'.'||t.tgname,jsonb_build_object('definition',pg_get_triggerdef(t.oid,true),'enabled',t.tgenabled)
  FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND NOT t.tgisinternal
  UNION ALL
  SELECT 'event_trigger', e.evtname,jsonb_build_object('event',e.evtevent,'tags',e.evttags,'enabled',e.evtenabled,'function',e.evtfoid::regprocedure::text)
  FROM pg_event_trigger e JOIN pg_proc p ON p.oid=e.evtfoid JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public'
  UNION ALL
  SELECT 'enum', t.oid::regtype::text,jsonb_build_object('labels',jsonb_agg(e.enumlabel ORDER BY e.enumsortorder))
  FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace JOIN pg_enum e ON e.enumtypid=t.oid WHERE n.nspname='public' GROUP BY t.oid
  UNION ALL
  SELECT 'relation_acl', c.oid::regclass::text,
    COALESCE((SELECT jsonb_agg(jsonb_build_object('role',CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END,'privilege',a.privilege_type,'grantable',a.is_grantable)
      ORDER BY a.grantee::regrole::text,a.privilege_type,a.is_grantable)
      FROM aclexplode(COALESCE(c.relacl,acldefault(CASE WHEN c.relkind='S' THEN 'S'::"char" ELSE 'r'::"char" END,c.relowner))) a),'[]'::jsonb)
  FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN ('r','p','v','m','S','f')
  UNION ALL
  SELECT 'column_acl', c.oid::regclass::text||'.'||a.attname,
    COALESCE((SELECT jsonb_agg(jsonb_build_object('role',CASE WHEN x.grantee=0 THEN 'PUBLIC' ELSE x.grantee::regrole::text END,'privilege',x.privilege_type,'grantable',x.is_grantable)
      ORDER BY x.grantee::regrole::text,x.privilege_type,x.is_grantable) FROM aclexplode(a.attacl) x),'[]'::jsonb)
  FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid JOIN pg_namespace n ON n.oid=c.relnamespace
  WHERE n.nspname='public' AND a.attnum>0 AND NOT a.attisdropped AND a.attacl IS NOT NULL
  UNION ALL
  SELECT 'function_acl',p.oid::regprocedure::text,
    COALESCE((SELECT jsonb_agg(jsonb_build_object('role',CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END,'privilege',a.privilege_type,'grantable',a.is_grantable)
      ORDER BY a.grantee::regrole::text,a.privilege_type,a.is_grantable) FROM aclexplode(COALESCE(p.proacl,acldefault('f',p.proowner))) a),'[]'::jsonb)
  FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public'
  UNION ALL
  SELECT 'default_acl', d.defaclrole::regrole::text||':'||COALESCE(n.nspname,'*')||':'||d.defaclobjtype::text,
    (SELECT jsonb_agg(jsonb_build_object('role',CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END,'privilege',a.privilege_type,'grantable',a.is_grantable)
      ORDER BY a.grantee::regrole::text,a.privilege_type,a.is_grantable) FROM aclexplode(d.defaclacl) a)
  FROM pg_default_acl d LEFT JOIN pg_namespace n ON n.oid=d.defaclnamespace WHERE n.nspname='public' OR d.defaclnamespace=0
  UNION ALL
  SELECT 'schema_acl',n.nspname,
    (SELECT jsonb_agg(jsonb_build_object('role',CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END,'privilege',a.privilege_type,'grantable',a.is_grantable)
      ORDER BY a.grantee::regrole::text,a.privilege_type,a.is_grantable) FROM aclexplode(COALESCE(n.nspacl,acldefault('n',n.nspowner))) a)
  FROM pg_namespace n WHERE n.nspname='public'
  UNION ALL
  SELECT 'role',r.rolname,jsonb_build_object('superuser',r.rolsuper,'inherit',r.rolinherit,
    'create_role',r.rolcreaterole,'create_db',r.rolcreatedb,'can_login',r.rolcanlogin,
    'replication',r.rolreplication,'bypass_rls',r.rolbypassrls,'connection_limit',r.rolconnlimit,
    'valid_until',r.rolvaliduntil,'setting_hashes',
    (SELECT jsonb_agg(md5(x) ORDER BY md5(x)) FROM unnest(r.rolconfig) x))
  FROM pg_roles r JOIN role_scope s ON s.oid=r.oid
  UNION ALL
  SELECT 'role_membership',m.member::regrole::text||'->'||m.roleid::regrole::text,
    jsonb_build_object('admin',m.admin_option,'inherit',m.inherit_option,'set_role',m.set_option)
  FROM pg_auth_members m JOIN role_scope s ON s.oid=m.member
  UNION ALL
  SELECT 'role_db_settings',r.rolname||':'||CASE WHEN d.setdatabase=0 THEN '*' ELSE 'current_database' END,
    (SELECT jsonb_agg(md5(x) ORDER BY md5(x)) FROM unnest(d.setconfig) x)
  FROM pg_db_role_setting d JOIN pg_roles r ON r.oid=d.setrole JOIN role_scope s ON s.oid=r.oid
  WHERE d.setdatabase=0 OR d.setdatabase=(SELECT oid FROM pg_database WHERE datname=current_database())
  UNION ALL
  -- Owner attributes vary between hosted Supabase and a CI postgres superuser.
  -- Keep them separate so a known owner difference cannot hide disabled RLS.
  SELECT 'owner',o.name,jsonb_build_object('role',r.rolname,'superuser',r.rolsuper,'bypass_rls',r.rolbypassrls)
  FROM (
    SELECT 'relation:'||c.oid::regclass::text AS name,c.relowner AS owner_id
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relkind IN ('r','p','v','m','S','f')
    UNION ALL
    SELECT 'function:'||p.oid::regprocedure::text,p.proowner
    FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='public' AND p.prokind IN ('f','p')
    UNION ALL
    SELECT 'schema:'||n.nspname,n.nspowner FROM pg_namespace n WHERE n.nspname='public'
    UNION ALL
    SELECT 'event_trigger:'||e.evtname,e.evtowner FROM pg_event_trigger e
      JOIN pg_proc p ON p.oid=e.evtfoid JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public'
  ) o JOIN pg_roles r ON r.oid=o.owner_id
  UNION ALL
  SELECT 'environment','postgresql_major',jsonb_build_object('major',current_setting('server_version_num')::integer/10000)
  UNION ALL
  SELECT 'extension',e.extname,jsonb_build_object('version',e.extversion,'schema',n.nspname)
  FROM pg_extension e JOIN pg_namespace n ON n.oid=e.extnamespace
)
SELECT kind,name,md5(definition::text) AS fingerprint,definition FROM objects ORDER BY kind,name;
COMMIT;
