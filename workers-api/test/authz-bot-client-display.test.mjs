import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { makeAuthzDb, authzDbUrl, seedUser } from './helpers/authz-db.mjs';
const read = name => readFileSync(new URL('../sql/' + name, import.meta.url), 'utf8');
const bootstrap = read('create-bot-connections-production.sql');
const staging = read('bot-connection-display-staging.sql');
const production = read('bot-connection-display-production.sql');
test('Bot display migration upgrades legacy rows idempotently, preserves RLS and adds only writer insert privileges', {skip: !authzDbUrl()}, async () => {
  assert.equal(staging, production);
  const {client} = await makeAuthzDb();
  const schema = 'bot_display_' + crypto.randomUUID().replaceAll('-', '');
  const table = `${schema}.bot_connections`;
  const roles = ['renote_workers_writer','renote_prod_workers_writer','anon','authenticated','service_role','workers_reader','renote_prod_workers_reader'];
  const scoped = sql => sql.replaceAll('public.bot_connections', table);
  try {
    await client.query(`CREATE SCHEMA ${schema}`);
    for (const role of roles) await client.query(`DO $$ BEGIN IF to_regrole('${role}') IS NULL THEN CREATE ROLE ${role} NOLOGIN NOSUPERUSER NOBYPASSRLS; END IF; END $$; GRANT USAGE ON SCHEMA ${schema} TO ${role};`);
    const legacy = bootstrap.replace(/  client_name text[\s\S]*?(?=  provider_grant_id text)/, '').replaceAll(',expires_at,client_name,redirect_host)', ',expires_at)');
    await client.query(scoped(legacy));
    const user = await seedUser(client, 'display_legacy');
    const subject = (await client.query('SELECT supabase_id::text FROM users WHERE id=$1', [user])).rows[0].supabase_id;
    const id = crypto.randomUUID();
    await client.query(`INSERT INTO ${table}(id,user_id,supabase_subject,client_id,provider_grant_id,scopes,expires_at) VALUES($1,$2,$3,'legacy','legacy-grant',ARRAY['tasks:read'],clock_timestamp()+interval '1 hour')`, [id,user,subject]);
    const before = (await client.query(`SELECT row_to_json(b) AS value FROM ${table} b WHERE id=$1`,[id])).rows[0].value;
    const policies = async () => (await client.query('SELECT policyname,roles,cmd,qual,with_check FROM pg_policies WHERE schemaname=$1 ORDER BY policyname',[schema])).rows;
    const beforePolicies = await policies();
    for (const sql of [staging, production, staging]) await client.query(scoped(sql));
    const current = (await client.query(`SELECT row_to_json(b) AS value FROM ${table} b WHERE id=$1`,[id])).rows[0].value;
    assert.deepEqual(current, {...before,client_name:null,redirect_host:null});
    assert.deepEqual(await policies(), beforePolicies);
    assert.equal((await client.query('SELECT relrowsecurity FROM pg_class WHERE oid=$1::regclass',[table])).rows[0].relrowsecurity,true);
    for (const role of roles) {
      for (const column of ['client_name','redirect_host']) {
        const p = (await client.query("SELECT has_column_privilege($1,$2,$3,'INSERT') AS ins, has_column_privilege($1,$2,$3,'UPDATE') AS upd",[role,table,column])).rows[0];
        assert.equal(p.ins, ['renote_workers_writer','renote_prod_workers_writer'].includes(role));
        assert.equal(p.upd,false);
      }
    }
    for (const [name,host] of [['😀'.repeat(65),'client.example'],['bad\nlabel','client.example'],['valid','client.example/private?code=secret']]) {
      await assert.rejects(client.query(`INSERT INTO ${table}(user_id,supabase_subject,client_id,provider_grant_id,scopes,expires_at,client_name,redirect_host) VALUES($1,$2,'fixture',$3,ARRAY['tasks:read'],clock_timestamp()+interval '1 hour',$4,$5)`,[user,subject,crypto.randomUUID(),name,host]), e=>e.code==='23514');
    }
    await client.query(scoped(bootstrap)); // Reapplying bootstrap retains the additional insert grants.
    assert.equal((await client.query("SELECT has_column_privilege('renote_prod_workers_writer',$1,'client_name','INSERT') AS ok",[table])).rows[0].ok,true);
  } finally {
    await client.query('ROLLBACK');
    await client.query('RESET ROLE');
    await client.query(`DROP SCHEMA ${schema} CASCADE`);
    client.release();
  }
});
