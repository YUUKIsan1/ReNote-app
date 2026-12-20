import assert from 'node:assert/strict';
import test from 'node:test';
import {exchangeBotCredential as configuredExchange} from '../src/bot-refresh-reuse.ts';
const exchangeBotCredential=(...args)=>configuredExchange(...args,'true');
const trusted={subject:crypto.randomUUID(),id:crypto.randomUUID(),expectedGrantId:'verified-grant'};
const request=(type='refresh_token')=>new Request('https://fixture.example/oauth/bot/token',{method:'POST',body:new URLSearchParams({grant_type:type,refresh_token:'fixture-opaque-secret'})});
function fixture(){const data=new Map();return{data,storage:{get:async k=>structuredClone(data.get(k)),put:async(k,v)=>data.set(k,structuredClone(v)),delete:async k=>data.delete(k),setAlarm:async()=>{}},revoked:[],async revoke(value){this.revoked.push(value);return false}}}
test('only a verified final 200 refresh persists the connection binding',async()=>{
 for(const [status,grant] of [[200,'refresh_token'],[400,'refresh_token'],[503,'refresh_token'],[200,'authorization_code']]){
  const f=fixture();let exchanges=0;
  const exchange=async cb=>{exchanges++;assert.equal(f.data.get('spent'),true);cb(trusted);return new Response(null,{status})};
  assert.equal((await exchangeBotCredential(f.storage,request(grant),exchange,f.revoke.bind(f))).status,status);
  assert.equal(f.data.has('refreshBinding'),status===200&&grant==='refresh_token');
  await exchangeBotCredential(f.storage,request(grant),exchange,f.revoke.bind(f));
  assert.equal(exchanges,1);assert.equal(f.revoked.length,status===200&&grant==='refresh_token'?1:0);
 }
});
test('legacy spent-only and repeated authorization codes cannot identify or revoke any grant',async()=>{
 const f=fixture();f.data.set('spent',true);
 for(const type of ['refresh_token','authorization_code'])assert.equal((await exchangeBotCredential(f.storage,request(type),async()=>{throw Error('must not exchange')},f.revoke.bind(f))).status,400);
 assert.equal(f.revoked.length,0);
});
test('provider failure never leaves an unverified target',async()=>{
 const f=fixture();
 await assert.rejects(exchangeBotCredential(f.storage,request(),async cb=>{
  cb(trusted);throw Error('provider persistence unavailable');
 },f.revoke.bind(f)));
 assert.equal(f.data.get('spent'),true);assert.equal(f.data.has('refreshBinding'),false);
 assert.equal((await exchangeBotCredential(f.storage,request(),async()=>{throw Error('must not exchange')},f.revoke.bind(f))).status,400);
 assert.equal(f.revoked.length,0);
});

test('disabled refresh revocation stays legacy 400 without SQL or a retry intent',async()=>{
 for(const flag of [undefined,'false','TRUE','true ',true,1,'1','']){
  const f=fixture();f.data.set('spent',true);f.data.set('refreshBinding',trusted);
  const result=await configuredExchange(f.storage,request(),async()=>{throw Error('must not exchange')},async()=>{throw Error('must not revoke without explicit opt-in')},flag);
  assert.equal(result.status,400);assert.equal((await result.json()).error,'invalid_grant');
  assert.equal(f.data.has('reuseComplete'),false);assert.equal(f.data.has('revocation'),false);
 }
});

test('missing or unsaved binding preserves an already issued 200 with a fixed diagnostic only',async t=>{
 const info=console.info,logs=[];console.info=line=>logs.push(JSON.parse(line));t.after(()=>{console.info=info});
 for(const mode of ['missing','storage']){
  const f=fixture(),put=f.storage.put;
  if(mode==='storage')f.storage.put=async(k,v)=>{if(k==='refreshBinding')throw Error('PRIVATE_STORAGE_ERROR');return put(k,v)};
  const result=await exchangeBotCredential(f.storage,request(),async cb=>{if(mode==='storage')cb(trusted);return Response.json({issued:true})},f.revoke.bind(f));
  assert.equal(result.status,200);assert.deepEqual(await result.json(),{issued:true});
  assert.equal(f.data.has('refreshBinding'),false);
  assert.equal((await exchangeBotCredential(f.storage,request(),async()=>{throw Error('must not exchange')},f.revoke.bind(f))).status,400);
  assert.equal(f.revoked.length,0);
 }
 assert.equal(logs.length,2);for(const log of logs)assert.deepEqual(log,{event:'bot.oauth',action:'refresh_binding_missing',target_type:'bot_connection',result:'unavailable'});
});
test('SQL failure propagates, while pending cleanup is retried and completion is idempotent',async()=>{
 const f=fixture();f.data.set('spent',true);f.data.set('refreshBinding',trusted);
 const run=revoke=>exchangeBotCredential(f.storage,request(),async()=>{throw Error('must not exchange')},revoke);
 await assert.rejects(run(async()=>{throw Error('SQL unavailable')}));assert.equal(f.data.has('reuseComplete'),false);
 assert.equal((await run(async()=>true)).status,400);assert.equal(f.data.has('reuseComplete'),false);
 assert.equal((await run(f.revoke.bind(f))).status,400);assert.equal(f.data.get('reuseComplete'),true);
 await run(f.revoke.bind(f));assert.equal(f.revoked.length,1);
});
