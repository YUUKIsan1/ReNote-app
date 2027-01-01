import assert from 'node:assert/strict';
import test from 'node:test';
import { createBotConnection } from '../src/bot-connections.ts';
import { AuthenticationError } from '../src/auth.ts';
const session = {kind:'browser',subject:'11111111-1111-4111-8111-111111111111',role:'authenticated',claims:{}};
const input = () => ({clientId:'test-client',providerGrantId:crypto.randomUUID(),scopes:['tasks:read'],expiresAt:new Date(Date.now()+60000)});
test('Bot connection creation keeps the 90-day cap and does not rewrite an expiry', async () => {
  const calls = [];
  const client = { query: async (...args) => { calls.push(String(args[0])); throw new Error('stop'); } };
  const proof = { id: 'proof' };
  await assert.rejects(createBotConnection(client, session, { ...input(), passkeyProof: proof, expiresAt: new Date(Date.now() + 91 * 86400000) }), AuthenticationError);
  assert.equal(calls.length, 0);
  await assert.rejects(createBotConnection(client, session, { ...input(), passkeyProof: proof, expiresAt: new Date(Date.now() + 90 * 86400000) }), error => error.message === 'stop');
  assert.equal(calls.some(sql => sql.includes('UPDATE') && sql.includes('expires_at')), false);
  assert.equal(calls.length > 0, true);
});

test('Bot connection creation rejects missing or null passkey proof before any DB query', async () => {
  for (const passkeyProof of [undefined,null]) {
    const calls=[];
    const client={query:async(...args)=>{calls.push(args);throw new Error('DB must not be reached without proof');}};
    await assert.rejects(createBotConnection(client,session,{...input(),passkeyProof}),AuthenticationError);
    assert.equal(calls.length,0);
  }
});

test('create scope keeps ordinary calls shared; an explicit create call chooses exclusive before the transaction', async()=>{
  const {useBotConnection}=await import('../src/bot-connections.ts');
  const scopes=['tasks:read','bot_requests:create'];
  const token={subject:session.subject,connectionId:crypto.randomUUID(),clientId:'fixture',providerGrantId:'grant',scopes,consentVersion:1,expiresAt:Date.now()/1000+600};
  for(const exclusive of [undefined,false,true]){
    const calls=[];const client={async query(sql){calls.push(sql);
      if(sql.includes('FROM bot_connections c'))return {rows:[{user_id:'42',scopes}]};
      return {rows:[]};
    }};
    await useBotConnection(client,token,scopes,async()=>{},exclusive===undefined?undefined:{exclusive});
    const account=calls.find(sql=>/pg_advisory_xact_lock(?:_shared)?\(hashtext\(/.test(sql));
    assert.ok(account);
    assert.equal(account.includes('pg_advisory_xact_lock_shared(hashtext('),exclusive!==true);
    assert.match(account,/hashtextextended[\s\S]*hashtext\([\s\S]*FROM storage/);
    assert.equal(calls.length,4);
  }
});

function reconsentFixture({routes=[{slot:'muse',connection_id:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'}],pending=false,routeError=null}={}) {
 const calls=[];
 const client={async query(sql,args){calls.push({sql,args});
  if(sql.includes('SELECT u.id::text'))return {rows:[{id:'42'}],rowCount:1};
  if(sql.includes('UPDATE bot_passkey_credentials'))return {rows:[{id:'proof'}],rowCount:1};
  if(sql.includes('FROM bot_assignee_routes')&&sql.includes('client_id')){if(routeError)throw routeError;return {rows:routes,rowCount:routes.length};}
  if(sql.includes('SELECT 1 FROM bot_requests'))return {rows:pending?[{one:1}]:[],rowCount:pending?1:0};
  return {rows:[],rowCount:1};
 }};
 const value={...input(),clientId:'same-client',scopes:['bot_requests:read','documents:draft:create'],passkeyProof:{id:'proof',previousCounter:0,newCounter:0,rpID:'fixture',credentialId:'fixture',publicKey:new Uint8Array([1])}};
 return {client,value,calls};
}
test('reconsent inherits a single same-client assignee in the connection transaction',async()=>{
 const {client,value,calls}=reconsentFixture();
 const id=await createBotConnection(client,session,value);
 const update=calls.find(c=>c.sql.includes('UPDATE bot_assignee_routes'));
 assert.ok(update);assert.ok(update.args.includes(id));assert.ok(update.args.includes('42'));assert.ok(update.args.includes('muse'));
 assert.ok(calls.find(c=>c.sql.includes('FROM bot_assignee_routes')&&c.sql.includes('client_id')).args.includes(value.clientId));
 assert.ok(calls.findIndex(c=>c===update)<calls.findIndex(c=>c.sql==='COMMIT'));
 assert.ok(calls.some(c=>c.sql.includes("set_config('renote.bot_request_actor','browser',true)")));
});
for(const [name,options] of [['pending',{pending:true}],['ambiguous',{routes:[{slot:'muse',connection_id:crypto.randomUUID()},{slot:'grok',connection_id:crypto.randomUUID()}]}],['unbound',{routes:[]}],['missing SQL',{routeError:{code:'42P01'}}]])test(`reconsent leaves ${name} routes and existing requests untouched`,async()=>{
 const {client,value,calls}=reconsentFixture(options);await createBotConnection(client,session,value);
 assert.equal(calls.some(c=>c.sql.includes('UPDATE bot_assignee_routes')),false);
 assert.equal(calls.some(c=>c.sql.includes('UPDATE bot_requests')),false);
 assert.ok(calls.some(c=>c.sql==='COMMIT'));
});
test('an unexpected assignee storage failure rolls back the whole connection',async()=>{
 const {client,value,calls}=reconsentFixture({routeError:{code:'42501'}});
 await assert.rejects(createBotConnection(client,session,value),e=>e.code==='42501');
 assert.ok(calls.some(c=>c.sql==='ROLLBACK'));assert.equal(calls.some(c=>c.sql==='COMMIT'),false);
});
