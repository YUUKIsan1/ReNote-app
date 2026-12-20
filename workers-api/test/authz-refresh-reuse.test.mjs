import assert from 'node:assert/strict';
import {test,after} from 'node:test';
import {readFileSync} from 'node:fs';
import {makeAuthzDb,authzDbUrl,authzInitOnce,seedUser} from './helpers/authz-db.mjs';
import {revokeBotConnection} from '../src/bot-connections.ts';
const file=n=>readFileSync(new URL('../sql/'+n,import.meta.url),'utf8');
const migration=file('bot-refresh-reuse-production.sql');
const roles=['renote_workers_writer','renote_prod_workers_writer','anon','authenticated','service_role','workers_reader','renote_prod_workers_reader'];
let pool;
after(async()=>{await pool?.end()});
async function fixture(t){
 const db=await makeAuthzDb();pool=db.pool;const c=db.client;
 t.after(async()=>{await c.query('ROLLBACK');await c.query('RESET ROLE');c.release()});
 const setup=`DO $$ DECLARE r text; BEGIN FOREACH r IN ARRAY ARRAY[${roles.map(r=>`'${r}'`).join(',')}] LOOP IF to_regrole(r) IS NULL THEN EXECUTE format('CREATE ROLE %I NOLOGIN NOBYPASSRLS',r);END IF;END LOOP;END $$;
 GRANT USAGE ON SCHEMA public TO ${roles.join(',')};GRANT SELECT ON users,withdrawn_users,withdrawal_storage_cleanups TO renote_workers_writer,renote_prod_workers_writer;`;
 await authzInitOnce(c,'public._refresh_reuse_fixture',setup+file('create-bot-connections-production.sql')+file('create-bot-writes-production.sql')+file('audit-lifecycle-production.sql')+migration);
 const user=await seedUser(c,'refresh_audit'),subject=(await c.query('SELECT supabase_id::text FROM users WHERE id=$1',[user])).rows[0].supabase_id;
 const id=crypto.randomUUID(),grant=crypto.randomUUID();
 await c.query(`INSERT INTO bot_connections(id,user_id,supabase_subject,client_id,provider_grant_id,scopes,expires_at) VALUES($1,$2,$3,'fixture',$4,ARRAY['tasks:read'],clock_timestamp()+interval '90 days')`,[id,user,subject,grant]);
 const role=async(r,fn)=>{await c.query(`SET ROLE ${r}`);try{return await fn()}finally{await c.query('RESET ROLE')}};
 const revoke=()=>role('renote_prod_workers_writer',()=>revokeBotConnection(c,{kind:'browser',subject},id,grant));
 const flush=()=>role('renote_prod_workers_writer',()=>c.query('SELECT public.flush_bot_refresh_reuse_audit($1::uuid)',[id]));
 return{c,id,user,subject,grant,role,revoke,flush};
}
const enabled={skip:!authzDbUrl()};
test('production write readiness: deployed schema passes; missing SQL, legacy CHECK and broadened privileges fail',enabled,async t=>{
 const f=await fixture(t),probe=file('verify-bot-writes-production.sql');
 assert.ok(Object.values((await f.c.query(probe)).rows[0]).every(v=>v===true));
 for(const [sql,key] of [
  ['DROP POLICY renote_prod_workers_writer_audit_write_actions ON audit_logs','writer_policy_ready'],
  ['ALTER TABLE audit_logs DISABLE ROW LEVEL SECURITY','rls_ready'],
  ['GRANT SELECT ON audit_logs TO renote_prod_workers_writer','writer_privileges_ready'],
  ['GRANT SELECT ON audit_logs TO authenticated','api_access_blocked'],
  ["ALTER TABLE audit_logs DROP CONSTRAINT audit_logs_bot_payload_check;ALTER TABLE audit_logs ADD CONSTRAINT audit_logs_bot_payload_check CHECK(jsonb_typeof(summary)='object')",'payload_checks_ready'],
  ['DROP FUNCTION public.prune_audit_logs()','lifecycle_ready'],
  ['DROP TABLE bot_write_receipts','tables_ready'],
 ]){
  await f.c.query('BEGIN');
  try{await f.c.query(sql);assert.equal((await f.c.query(probe)).rows[0][key],false)}
  finally{await f.c.query('ROLLBACK')}
 }
 await f.c.query('BEGIN');
 try{
  await f.c.query('DROP TABLE bot_write_receipts;DROP TABLE audit_logs CASCADE');
  const missing=(await f.c.query(probe)).rows[0];
  assert.ok(Object.values(missing).every(v=>v===false));
  // The initial write/lifecycle setup also passes without enabling or applying refresh reuse SQL.
  await f.c.query('DROP FUNCTION public.flush_bot_refresh_reuse_audit(uuid)');
  // Keep this destructive fixture inside the outer rollback; production files own their transactions.
  for(const name of ['create-bot-writes-production.sql','audit-lifecycle-production.sql']){
   await f.c.query(file(name).replace(/^BEGIN;$/m,'').replace(/^COMMIT;$/m,''));
  }
  assert.ok(Object.values((await f.c.query(probe)).rows[0]).every(v=>v===true));
 }finally{await f.c.query('ROLLBACK')}
});
test('refresh audit: commit revocation before audit; retries and concurrent generations produce one row',enabled,async t=>{
 const f=await fixture(t);await f.revoke();
 assert.ok((await f.c.query('SELECT revoked_at FROM bot_connections WHERE id=$1',[f.id])).rows[0].revoked_at);
 assert.equal((await f.c.query('SELECT count(*)::int n FROM audit_logs WHERE request_id=$1',[f.id])).rows[0].n,0);
 const peer=await pool.connect();
 try{await peer.query('SET ROLE renote_prod_workers_writer');await Promise.all([f.flush(),peer.query('SELECT public.flush_bot_refresh_reuse_audit($1::uuid)',[f.id])])}
 finally{await peer.query('RESET ROLE');peer.release()}
 // A replayed outbox delivery must still be deduplicated by the audit index.
 await f.c.query('INSERT INTO bot_refresh_reuse_outbox(connection_id,actor_user_id) VALUES($1,$2)',[f.id,f.user]);
 await f.flush();await f.revoke();await f.flush();
 const rows=(await f.c.query('SELECT * FROM audit_logs WHERE request_id=$1',[f.id])).rows;
 assert.equal(rows.length,1);assert.equal(rows[0].action,'bot.refresh_reuse_revoked');assert.equal(rows[0].target_id,null);
 assert.deepEqual(rows[0].summary,{connection_id:f.id,changed:true});
 assert.equal((await f.c.query('SELECT count(*)::int n FROM bot_refresh_reuse_outbox WHERE connection_id=$1',[f.id])).rows[0].n,0);
});
test('refresh audit: INSERT failure retains queue and revocation; withdrawal before recovery preserves a NULL actor',enabled,async t=>{
 const f=await fixture(t);await f.revoke();
 await f.c.query(`CREATE FUNCTION public._deny_refresh_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'fixture audit failure';END $$;
 CREATE TRIGGER _deny_refresh_audit BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION public._deny_refresh_audit()`);
 try{await assert.rejects(f.flush());assert.equal((await f.c.query('SELECT count(*)::int n FROM bot_refresh_reuse_outbox WHERE connection_id=$1',[f.id])).rows[0].n,1)}
 finally{await f.c.query('DROP TRIGGER _deny_refresh_audit ON audit_logs;DROP FUNCTION public._deny_refresh_audit()')}
 await f.c.query('DELETE FROM users WHERE id=$1',[f.user]);await f.flush();
 const row=(await f.c.query('SELECT actor_user_id,summary FROM audit_logs WHERE request_id=$1',[f.id])).rows[0];
 assert.equal(row.actor_user_id,null);assert.deepEqual(row.summary,{connection_id:f.id,changed:true});
});
test('refresh audit: app roles cannot forge/read events, choose another actor, or weaken old write shapes',enabled,async t=>{
 const f=await fixture(t);
 for(const r of roles.filter(r=>!r.endsWith('workers_writer'))){
  assert.equal((await f.c.query('SELECT has_function_privilege($1,\'public.flush_bot_refresh_reuse_audit(uuid)\',\'EXECUTE\') allowed',[r])).rows[0].allowed,false);
 }
 await assert.rejects(f.role('renote_prod_workers_writer',()=>f.c.query('SELECT * FROM bot_refresh_reuse_outbox')));
 await assert.rejects(f.role('renote_prod_workers_writer',()=>f.c.query('SELECT * FROM audit_logs')));
 await assert.rejects(f.role('renote_prod_workers_writer',()=>f.c.query('INSERT INTO bot_refresh_reuse_outbox(connection_id,actor_user_id) VALUES($1,$2)',[f.id,f.user])));
 await f.revoke();
 const outsider=await seedUser(f.c,'fr_actor');
 await f.c.query('BEGIN');
 try{
  await f.c.query("SELECT set_config('renote.bot_subject',$1,true)",[f.subject]);
  await f.c.query('SET LOCAL ROLE renote_prod_workers_writer');
  await assert.rejects(f.c.query('INSERT INTO bot_refresh_reuse_outbox(connection_id,actor_user_id) VALUES($1,$2) ON CONFLICT DO NOTHING',[f.id,outsider]),e=>e.code==='42501');
 }finally{await f.c.query('ROLLBACK')}
 await assert.rejects(f.role('renote_prod_workers_writer',()=>f.c.query(`INSERT INTO audit_logs(actor_user_id,action,target_type,target_id,summary,request_id,source,result) VALUES($1,'bot.refresh_reuse_revoked','bot_connection',NULL,$2,$3,'api','success')`,[f.user,JSON.stringify({connection_id:f.id,changed:true}),crypto.randomUUID()])));
 for(const [action,target,id,summary] of [
  ['bot.task_status_changed','task',null,{connection_id:f.id,changed:true,from_status:'pending',to_status:'in_progress'}],
  ['bot.task_status_changed','bot_connection',1,{connection_id:f.id,changed:true}],
  ['bot.refresh_reuse_revoked','bot_connection',1,{connection_id:f.id,changed:true}],
  ['bot.refresh_reuse_revoked','bot_connection',null,{connection_id:f.id,changed:true,token:'forbidden'}],
 ])await assert.rejects(f.c.query(`INSERT INTO audit_logs(actor_user_id,action,target_type,target_id,summary,request_id,source,result) VALUES($1,$2,$3,$4,$5,$6,'api','success')`,[f.user,action,target,id,JSON.stringify(summary),crypto.randomUUID()]));
 await f.flush();
});
test('refresh audit: migration is idempotent and generic write bootstrap preserves the dedicated audit policy',enabled,async t=>{
 const f=await fixture(t);await f.c.query(migration);await f.c.query(file('create-bot-writes-production.sql'));
 await f.revoke();await f.flush();
 assert.equal((await f.c.query('SELECT count(*)::int n FROM audit_logs WHERE request_id=$1',[f.id])).rows[0].n,1);
 const probe=readFileSync(new URL('./fixtures/refresh-policy.sql',import.meta.url),'utf8');
 assert.ok(Object.values((await f.c.query(probe)).rows[0]).every(v=>v===true));
 await f.c.query('BEGIN');
 try{
  await f.c.query('DROP POLICY renote_prod_workers_writer_audit_write_actions ON public.audit_logs');
  assert.equal((await f.c.query(probe)).rows[0].writer_policy_ready,false);
 }finally{await f.c.query('ROLLBACK')}
});

test('refresh audit: grant mismatch and another subject cannot revoke or enqueue the victim',enabled,async t=>{
 const f=await fixture(t),otherUser=await seedUser(f.c,'other_refresh');
 const otherSubject=(await f.c.query('SELECT supabase_id::text FROM users WHERE id=$1',[otherUser])).rows[0].supabase_id;
 await assert.rejects(f.role('renote_prod_workers_writer',()=>revokeBotConnection(f.c,{kind:'browser',subject:f.subject},f.id,'wrong-grant')));
 assert.equal(await f.role('renote_prod_workers_writer',()=>revokeBotConnection(f.c,{kind:'browser',subject:otherSubject},f.id,f.grant)),null);
 assert.equal((await f.c.query('SELECT revoked_at FROM bot_connections WHERE id=$1',[f.id])).rows[0].revoked_at,null);
 assert.equal((await f.c.query('SELECT count(*)::int n FROM bot_refresh_reuse_outbox WHERE connection_id=$1',[f.id])).rows[0].n,0);
});

test('refresh audit: old write shape is still accepted only for a live owner connection',enabled,async t=>{
 const f=await fixture(t);
 const insert=()=>f.role('renote_prod_workers_writer',async()=>{
  await f.c.query('BEGIN');try{
   await f.c.query("SELECT set_config('renote.bot_subject',$1,true)",[f.subject]);
   await f.c.query(`INSERT INTO audit_logs(actor_user_id,action,target_type,target_id,summary,request_id,source,result) VALUES($1,'bot.task_status_changed','task',1,$2,gen_random_uuid(),'api','success')`,[f.user,JSON.stringify({connection_id:f.id,changed:true,from_status:'pending',to_status:'in_progress'})]);
   await f.c.query('COMMIT');
  }catch(e){await f.c.query('ROLLBACK');throw e}
 });
 await insert();await f.revoke();await assert.rejects(insert());await f.flush();
});

test('refresh audit: a live connection cannot bypass the dedicated function through old writer INSERT grants',enabled,async t=>{
 const f=await fixture(t);
 await f.c.query('BEGIN');
 try{
  await f.c.query("SELECT set_config('renote.bot_subject',$1,true)",[f.subject]);
  await f.c.query('SET LOCAL ROLE renote_prod_workers_writer');
  await assert.rejects(f.c.query(`INSERT INTO audit_logs(actor_user_id,action,target_type,target_id,summary,request_id,source,result) VALUES($1,'bot.refresh_reuse_revoked','bot_connection',NULL,$2,$3,'api','success')`,[f.user,JSON.stringify({connection_id:f.id,changed:true}),crypto.randomUUID()]),e=>e.code==='42501');
 }finally{await f.c.query('ROLLBACK')}
});

test('refresh audit: a same-name non-unique index makes the migration fail closed',enabled,async t=>{
 const f=await fixture(t);await f.c.query('BEGIN');
 try{
  await f.c.query("DROP INDEX audit_logs_refresh_reuse_connection_unique;CREATE INDEX audit_logs_refresh_reuse_connection_unique ON audit_logs(action)");
  await assert.rejects(f.c.query(migration),/uniqueness index does not match/);
 }finally{await f.c.query('ROLLBACK')}
});

test('refresh audit: an already manually revoked connection does not emit a new changed event',enabled,async t=>{
 const f=await fixture(t);
 await f.role('renote_prod_workers_writer',()=>revokeBotConnection(f.c,{kind:'browser',subject:f.subject},f.id));
 await f.revoke();await f.flush();
 assert.equal((await f.c.query('SELECT count(*)::int n FROM bot_refresh_reuse_outbox WHERE connection_id=$1',[f.id])).rows[0].n,0);
 assert.equal((await f.c.query("SELECT count(*)::int n FROM audit_logs WHERE action='bot.refresh_reuse_revoked' AND request_id=$1",[f.id])).rows[0].n,0);
});
