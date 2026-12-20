import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { after, test } from "node:test";
import { authzDbUrl, authzInitOnce, makeAuthzDb, seedUser } from "./helpers/authz-db.mjs";

const sql = name => readFileSync(new URL(`../sql/${name}`, import.meta.url), "utf8");
const lifecyclePath = new URL("../sql/audit-lifecycle-production.sql", import.meta.url);
const lifecycle = existsSync(lifecyclePath) ? readFileSync(lifecyclePath, "utf8") : "";
const roles = ["renote_workers_writer", "renote_prod_workers_writer", "workers_reader", "renote_prod_workers_reader", "anon", "authenticated", "service_role"];
const setup = `DO $$ DECLARE r text; BEGIN FOREACH r IN ARRAY ARRAY[${roles.map(r=>`'${r}'`).join(",")}] LOOP
 IF to_regrole(r) IS NULL THEN EXECUTE format('CREATE ROLE %I NOLOGIN NOSUPERUSER NOBYPASSRLS',r); END IF;
 END LOOP; END $$;
 GRANT USAGE ON SCHEMA public TO ${roles.join(",")};
 GRANT SELECT ON users,withdrawn_users,withdrawal_storage_cleanups TO renote_prod_workers_writer;
 GRANT DELETE ON users TO renote_prod_workers_writer;`;
let sharedPool;
after(async () => { if (sharedPool) await sharedPool.end(); });
async function fixture(t) {
 const {pool,client}=await makeAuthzDb(); sharedPool=pool;
 t.after(async()=>{await client.query("ROLLBACK");await client.query("RESET ROLE");client.release();});
 await authzInitOnce(client,"public._audit_lifecycle_fixture",setup+sql("create-bot-connections-production.sql")+sql("create-bot-writes-production.sql")+lifecycle);
 const actor=await seedUser(client,"audit_lifecycle");
 const subject=(await client.query("SELECT supabase_id::text FROM users WHERE id=$1",[actor])).rows[0].supabase_id;
 const connection=crypto.randomUUID();
 await client.query(`INSERT INTO bot_connections(id,user_id,supabase_subject,client_id,provider_grant_id,scopes,consent_version,expires_at)
 VALUES($1,$2,$3,'audit-test',$4,ARRAY['tasks:read'],1,clock_timestamp()+interval '1 day')`,[connection,actor,subject,crypto.randomUUID()]);
 const insert=async(days=0,n=1)=> (await client.query(`INSERT INTO audit_logs(actor_user_id,action,target_type,target_id,summary,request_id,source,result,occurred_at)
 SELECT $1,'bot.task_status_changed','task',1,$2::jsonb,gen_random_uuid(),'api','success',clock_timestamp()-make_interval(days=>$3)
 FROM generate_series(1,$4::int) RETURNING id`,[actor,JSON.stringify({connection_id:connection,changed:true,from_status:"pending",to_status:"in_progress"}),days,n])).rows.map(r=>r.id);
 const role=async(name,fn)=>{await client.query(`SET ROLE ${name}`);try{return await fn();}finally{await client.query("RESET ROLE");}};
 const prune=()=>role("renote_audit_scheduler",()=>client.query("SELECT * FROM public.prune_audit_logs()"));
 return {client,pool,actor,subject,connection,insert,role,prune};
}
const enabled={skip:!authzDbUrl()};

test("audit withdrawal: SET NULL is atomic, keeps other actors and receipts cascade only with the connection",enabled,async t=>{
 const f=await fixture(t), own=(await f.insert())[0];
 const other=await seedUser(f.client,"other_audit_actor");
 const otherRow=(await f.client.query(`INSERT INTO audit_logs(actor_user_id,action,target_type,target_id,summary,request_id,source,result)
 SELECT $1,action,target_type,target_id,summary,gen_random_uuid(),source,result FROM audit_logs WHERE id=$2 RETURNING id`,[other,own])).rows[0].id;
 await f.client.query(`INSERT INTO bot_write_receipts(connection_id,request_id,tool,fingerprint,target_id,status,version)
 VALUES($1,gen_random_uuid(),'set_task_status',repeat('a',64),1,'pending','v1')`,[f.connection]);
 await f.client.query("BEGIN");
 await f.role("renote_prod_workers_writer",()=>f.client.query("DELETE FROM users WHERE id=$1",[f.actor]));
 assert.equal((await f.client.query("SELECT actor_user_id FROM audit_logs WHERE id=$1",[own])).rows[0].actor_user_id,null);
 assert.equal((await f.client.query("SELECT count(*)::int AS n FROM bot_write_receipts WHERE connection_id=$1",[f.connection])).rows[0].n,0);
 await f.client.query("ROLLBACK");
 assert.equal((await f.client.query("SELECT actor_user_id::text AS actor FROM audit_logs WHERE id=$1",[own])).rows[0].actor,f.actor);
 assert.equal((await f.client.query("SELECT count(*)::int AS n FROM bot_write_receipts WHERE connection_id=$1",[f.connection])).rows[0].n,1);
 await f.role("renote_prod_workers_writer",()=>f.client.query("DELETE FROM users WHERE id=$1",[f.actor]));
 assert.equal((await f.client.query("SELECT actor_user_id FROM audit_logs WHERE id=$1",[own])).rows[0].actor_user_id,null);
 assert.equal((await f.client.query("SELECT actor_user_id::text AS actor FROM audit_logs WHERE id=$1",[otherRow])).rows[0].actor,other);
});

test("audit retention: fixed 365-day cutoff, bounded batches, retry and receipt preservation",enabled,async t=>{
 const f=await fixture(t);
 await f.client.query("DELETE FROM audit_logs WHERE occurred_at < clock_timestamp()-interval '365 days'");
 const young=(await f.insert(364))[0], old=await f.insert(366,1001);
 const near=(await f.insert(365,2));
 await f.client.query("UPDATE audit_logs SET occurred_at=clock_timestamp()-interval '365 days'+interval '1 minute' WHERE id=$1",[near[0]]);
 await f.client.query("UPDATE audit_logs SET occurred_at=clock_timestamp()-interval '365 days'-interval '1 minute' WHERE id=$1",[near[1]]);
 await f.client.query(`INSERT INTO bot_write_receipts(connection_id,request_id,tool,fingerprint,target_id,status,version,created_at)
 VALUES($1,gen_random_uuid(),'set_task_status',repeat('b',64),1,'pending','v1',clock_timestamp()-interval '400 days')`,[f.connection]);
 const first=(await f.prune()).rows[0];
 assert.equal(Number(first.deleted),1000);assert.equal(first.has_more,true);
 assert.equal(Number((await f.prune()).rows[0].deleted),2);
 assert.equal(Number((await f.prune()).rows[0].deleted),0);
 assert.equal((await f.client.query("SELECT count(*)::int AS n FROM audit_logs WHERE id=ANY($1::uuid[])",[old])).rows[0].n,0);
 assert.equal((await f.client.query("SELECT count(*)::int AS n FROM audit_logs WHERE id=$1",[young])).rows[0].n,1);
 assert.deepEqual((await f.client.query("SELECT id FROM audit_logs WHERE id=ANY($1::uuid[])",[near])).rows.map(r=>r.id),[near[0]]);
 assert.equal((await f.client.query("SELECT count(*)::int AS n FROM bot_write_receipts WHERE connection_id=$1",[f.connection])).rows[0].n,1);
});

test("audit lifecycle: bootstrap reapplication retains purge and app INSERT boundaries",enabled,async t=>{
 const f=await fixture(t);
 for(let n=0;n<2;n++)await f.client.query(sql("create-bot-writes-production.sql"));
 await f.insert(366);
 assert(Number((await f.prune()).rows[0].deleted)>=1);
 await f.role("renote_prod_workers_writer",async()=>{
  await f.client.query("SELECT set_config('renote.bot_subject',$1,false)",[f.subject]);
  await assert.rejects(f.client.query(`INSERT INTO audit_logs(actor_user_id,action,target_type,target_id,summary,request_id,source,result)
   VALUES(NULL,'bot.task_status_changed','task',1,$1::jsonb,gen_random_uuid(),'api','success')`,[JSON.stringify({connection_id:f.connection,changed:true,from_status:"pending",to_status:"in_progress"})]),e=>e.code==="42501");
 });
 for(const role of roles)await f.role(role,async()=>{
  await assert.rejects(f.client.query("SELECT * FROM public.prune_audit_logs()"),e=>e.code==="42501");
  for(const command of ["UPDATE audit_logs SET actor_user_id=NULL","DELETE FROM audit_logs","TRUNCATE audit_logs"])
   await assert.rejects(f.client.query(command),e=>e.code==="42501");
  for(const target of ["renote_audit_scheduler","renote_audit_purge_owner"])
   assert.equal((await f.client.query("SELECT pg_has_role(current_user,$1,'MEMBER') AS member",[target])).rows[0].member,false);
 });
});

test("audit retention: concurrent runner cannot bypass the advisory lock; failure rolls back the batch",enabled,async t=>{
 const f=await fixture(t);await f.insert(366);
 const lock=await f.pool.connect();
 try {
  await lock.query("BEGIN; SELECT pg_advisory_xact_lock(868365)");
  const skipped=(await f.prune()).rows[0];assert.equal(Number(skipped.deleted),0);assert.equal(skipped.has_more,true);
  await lock.query("ROLLBACK");
 } finally {lock.release();}
 await f.client.query("BEGIN");
 assert(Number((await f.prune()).rows[0].deleted)>=1);
 await f.client.query("ROLLBACK");
 assert(Number((await f.prune()).rows[0].deleted)>=1);
});

test("audit actor FK: absent actors cannot be inserted after withdrawal",enabled,async t=>{
 const f=await fixture(t);await f.insert();
 await f.client.query("DELETE FROM users WHERE id=$1",[f.actor]);
 await assert.rejects(f.insert(),e=>e.code==="23503");
});

test("audit retention: database failures are fixed messages and do not partially delete",enabled,async t=>{
 const f=await fixture(t), old=await f.insert(366,2);
 await f.client.query(`CREATE FUNCTION pg_temp.reject_audit_delete() RETURNS trigger LANGUAGE plpgsql AS $$
  BEGIN RAISE EXCEPTION 'PRIVATE_AUDIT_CONTENT'; END $$;
  CREATE TRIGGER reject_audit_delete BEFORE DELETE ON audit_logs FOR EACH ROW EXECUTE FUNCTION pg_temp.reject_audit_delete()`);
 try {
  await assert.rejects(f.prune(),e=>e.code==='P0001' && e.message==='Audit retention failed' && !JSON.stringify(e).includes('PRIVATE_AUDIT_CONTENT'));
  assert.equal((await f.client.query("SELECT count(*)::int AS n FROM audit_logs WHERE id=ANY($1::uuid[])",[old])).rows[0].n,2);
 } finally {await f.client.query("DROP TRIGGER reject_audit_delete ON audit_logs");}
});

test("audit scheduler: missing pg_cron fails closed without registration",enabled,async t=>{
 const f=await fixture(t);
 assert.equal((await f.client.query("SELECT EXISTS(SELECT 1 FROM pg_extension WHERE extname='pg_cron') AS present")).rows[0].present,false);
 await assert.rejects(f.client.query(sql("schedule-audit-lifecycle-production.sql")),/verified pg_cron with UTC/);
 await f.client.query("ROLLBACK");
});

test("audit scheduler: table ownership alone does not authorize SET ROLE",enabled,async t=>{
 const f=await fixture(t);
 await f.client.query(`BEGIN; CREATE ROLE audit_schedule_fixture NOLOGIN;
  GRANT USAGE,CREATE ON SCHEMA public TO audit_schedule_fixture;
  ALTER TABLE audit_logs OWNER TO audit_schedule_fixture; SET LOCAL ROLE audit_schedule_fixture`);
 await assert.rejects(f.client.query(sql("schedule-audit-lifecycle-production.sql")),/owner cannot set scheduler role/);
 await f.client.query("ROLLBACK");
});

test("audit scheduler: optional app roles may be absent; every existing app role stays isolated",enabled,async t=>{
 const f=await fixture(t);
 const boundary=sql("schedule-audit-lifecycle-production.sql").match(/DO \$application_roles\$[\s\S]*?END \$application_roles\$;/)?.[0];
 assert(boundary,"scheduler must check app roles before registering the job");
 await f.client.query("BEGIN");
 for(const absent of [["renote_prod_workers_writer"],roles]) {
  await f.client.query("SAVEPOINT optional_roles");
  for(const [i,role] of absent.entries())
   await f.client.query(`ALTER ROLE ${role} RENAME TO audit_schedule_hidden_${i}`);
  await f.client.query(boundary);
  for(const role of absent)
   assert.equal((await f.client.query("SELECT to_regrole($1) AS role",[role])).rows[0].role,null);
  await f.client.query("ROLLBACK TO SAVEPOINT optional_roles");
 }
 for(const role of roles)for(const grant of [
  `GRANT EXECUTE ON FUNCTION public.prune_audit_logs() TO ${role}`,
  `GRANT renote_audit_purge_owner TO ${role}`,
  `GRANT renote_audit_scheduler TO ${role}`,
 ]) {
  await f.client.query("SAVEPOINT unsafe_app_role");
  await f.client.query(grant);
  await assert.rejects(f.client.query(boundary),e=>e.code==='P0001' && /Application role must not reach audit maintenance/.test(e.message));
  await f.client.query("ROLLBACK TO SAVEPOINT unsafe_app_role");
 }
 for(const target of ["renote_audit_purge_owner","renote_audit_scheduler"]) {
  await f.client.query("SAVEPOINT indirect_app_role");
  await f.client.query(`CREATE ROLE audit_schedule_bridge NOLOGIN; GRANT ${target} TO audit_schedule_bridge`);
  for(const role of roles) {
   await f.client.query("SAVEPOINT indirect_member");
   await f.client.query(`GRANT audit_schedule_bridge TO ${role}`);
   await assert.rejects(f.client.query(boundary),e=>e.code==='P0001' && /Application role must not reach audit maintenance/.test(e.message));
   await f.client.query("ROLLBACK TO SAVEPOINT indirect_member");
  }
  await f.client.query("ROLLBACK TO SAVEPOINT indirect_app_role");
 }
 await f.client.query(boundary);
 await f.client.query("ROLLBACK");
});

test("audit scheduler: registration uses a scalar id, reapplies one job and rejects another owner",enabled,async t=>{
 const f=await fixture(t);
 const registration=sql("schedule-audit-lifecycle-production.sql").match(/DO \$schedule\$[\s\S]*?END \$schedule\$;/)?.[0];
 assert(registration,"scheduler registration SQL must be present");
 await f.client.query("BEGIN");
 const installed=(await f.client.query("SELECT EXISTS(SELECT 1 FROM pg_extension WHERE extname='pg_cron') AS installed")).rows[0].installed;
 if(!installed) {
  // SQL namespace/idempotency contract only. Real pg_cron execution is a
  // separate opt-in verification; CI must not imply the engine ran here.
  assert.equal((await f.client.query("SELECT to_regnamespace('cron') AS ns")).rows[0].ns,null);
  await f.client.query(`CREATE SCHEMA cron;
   CREATE TABLE cron.job (
    jobid bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    jobname text NOT NULL, schedule text NOT NULL, command text NOT NULL,
    database text NOT NULL DEFAULT current_database(),
    username text NOT NULL DEFAULT current_user, active boolean NOT NULL DEFAULT true,
    UNIQUE(jobname,username)
   );
   CREATE FUNCTION cron.schedule(p_name text,p_schedule text,p_command text) RETURNS bigint
   LANGUAGE sql AS $fixture$
    INSERT INTO cron.job(jobname,schedule,command) VALUES(p_name,p_schedule,p_command)
    ON CONFLICT(jobname,username) DO UPDATE SET schedule=excluded.schedule,command=excluded.command
    RETURNING jobid
   $fixture$`);
 }
 const jobs=()=>f.client.query("SELECT jobid::text,schedule,command,database,username,active FROM cron.job WHERE jobname='renote-audit-retention-daily'");
 await f.client.query(registration);
 const first=(await jobs()).rows;
 assert.equal(first.length,1);
 assert.equal(first[0].schedule,'17 0 * * *');
 assert.equal(first[0].database,(await f.client.query("SELECT current_database() AS db")).rows[0].db);
 assert.equal(first[0].username,(await f.client.query("SELECT current_user AS role")).rows[0].role);
 assert.equal(first[0].active,true);
 assert.equal(first[0].command,"SET LOCAL ROLE renote_audit_scheduler; SET LOCAL statement_timeout='10s'; SET LOCAL lock_timeout='2s'; SELECT * FROM public.prune_audit_logs();");
 await f.client.query(registration);
 assert.deepEqual((await jobs()).rows,first);
 await f.client.query("SAVEPOINT another_job_owner");
 await f.client.query("UPDATE cron.job SET username='renote_audit_scheduler' WHERE jobname='renote-audit-retention-daily'");
 await assert.rejects(f.client.query(registration),e=>e.code==='P0001' && /already owned by another role/.test(e.message));
 await f.client.query("ROLLBACK TO SAVEPOINT another_job_owner");
 assert.deepEqual((await jobs()).rows,first);
 await f.client.query("ROLLBACK");
});

test("audit lifecycle: unexpected ACLs and inherited maintenance access are repaired or rejected",enabled,async t=>{
 const f=await fixture(t);
 const guard=sql("ci/security-exposure-check.sql").match(/DO \$audit_lifecycle\$[\s\S]*?END \$audit_lifecycle\$;/)[0];
 await f.client.query(guard);
 await f.client.query("DO $$ BEGIN IF to_regrole('audit_unexpected_fixture') IS NULL THEN CREATE ROLE audit_unexpected_fixture NOLOGIN; END IF; END $$");
 await f.client.query("GRANT EXECUTE ON FUNCTION public.prune_audit_logs() TO audit_unexpected_fixture");
 await assert.rejects(f.client.query(guard),/Unexpected audit maintenance execute grant/);
 await f.client.query(lifecycle);await f.client.query(lifecycle);await f.client.query(guard);
 assert.equal((await f.client.query("SELECT has_function_privilege('audit_unexpected_fixture','public.prune_audit_logs()','EXECUTE') AS allowed")).rows[0].allowed,false);
 await f.client.query("GRANT renote_audit_scheduler TO audit_unexpected_fixture");
 try {await assert.rejects(f.client.query(guard),/Untrusted role must not reach/);}
 finally {await f.client.query("REVOKE renote_audit_scheduler FROM audit_unexpected_fixture");}
 await f.client.query(guard);
 await f.insert(366);assert(Number((await f.prune()).rows[0].deleted)>=1);
 await f.client.query(guard);
});

test("audit lifecycle: bounded legacy orphan migration validates; an oversized backfill rolls back",enabled,async t=>{
 const f=await fixture(t), ids=await f.insert(0,2);
 await f.client.query("BEGIN; ALTER TABLE audit_logs DROP CONSTRAINT audit_logs_actor_user_fk");
 await f.client.query("DELETE FROM users WHERE id=$1",[f.actor]);
 await f.client.query(lifecycle);
 assert.equal((await f.client.query("SELECT count(*)::int AS n FROM audit_logs WHERE id=ANY($1::uuid[]) AND actor_user_id IS NULL",[ids])).rows[0].n,2);
 const next=await seedUser(f.client,"legacy_orphan");
 await f.client.query("BEGIN; ALTER TABLE audit_logs DROP CONSTRAINT audit_logs_actor_user_fk");
 await f.client.query(`INSERT INTO audit_logs(actor_user_id,action,target_type,target_id,summary,request_id,source,result)
 SELECT $1,action,target_type,target_id,summary,gen_random_uuid(),source,result FROM audit_logs a CROSS JOIN generate_series(1,1001) WHERE a.id=$2`,[next,ids[0]]);
 await f.client.query("DELETE FROM users WHERE id=$1",[next]);
 await assert.rejects(f.client.query(lifecycle),/bounded owner backfill/);
 await f.client.query("ROLLBACK");
 assert.equal((await f.client.query("SELECT convalidated FROM pg_constraint WHERE conname='audit_logs_actor_user_fk'")).rows[0].convalidated,true);
 assert.equal((await f.client.query("SELECT count(*)::int AS n FROM users WHERE id=$1",[next])).rows[0].n,1);
});

test("audit lifecycle: NOSUPERUSER owner with initial ADMIN-only membership can apply and reapply",enabled,async t=>{
 const f=await fixture(t);
 // Keep ownership/role changes uncommitted so other authz files retain their
 // original fixture. Only the SQL's transaction envelope is supplied here.
 const body=lifecycle.replace(/^BEGIN;$/m,"").replace(/^COMMIT;$/m,"");
 await f.client.query(`BEGIN;
  CREATE ROLE audit_owner_fixture NOLOGIN NOSUPERUSER NOBYPASSRLS CREATEROLE NOINHERIT;
  GRANT USAGE,CREATE ON SCHEMA public TO audit_owner_fixture;
  GRANT SELECT,REFERENCES ON public.users TO audit_owner_fixture;
  ALTER TABLE public.audit_logs OWNER TO audit_owner_fixture;
  GRANT renote_audit_purge_owner,renote_audit_scheduler TO audit_owner_fixture WITH ADMIN TRUE,INHERIT FALSE,SET FALSE;
  SET LOCAL ROLE audit_owner_fixture`);
 try {
  assert.equal((await f.client.query("SELECT pg_has_role(current_user,'renote_audit_purge_owner','SET') AS allowed")).rows[0].allowed,false);
  for(let n=0;n<3;n++)await f.client.query(body);
  const guard=sql("ci/security-exposure-check.sql").match(/DO \$audit_lifecycle\$[\s\S]*?END \$audit_lifecycle\$;/)[0];
  await f.client.query(guard);
  await f.insert(366);
  await f.client.query("SET LOCAL ROLE renote_audit_scheduler");
  assert(Number((await f.client.query("SELECT * FROM public.prune_audit_logs()")).rows[0].deleted)>=1);
 } finally {await f.client.query("ROLLBACK");}
});

test("audit lifecycle: ordinary app writer cannot apply the owner migration",enabled,async t=>{
 const f=await fixture(t);
 await f.client.query("SET ROLE renote_prod_workers_writer");
 try {await assert.rejects(f.client.query(lifecycle),/requires the protected table owner/);}
 finally {await f.client.query("ROLLBACK; RESET ROLE");}
});
