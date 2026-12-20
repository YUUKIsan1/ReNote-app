import assert from 'node:assert/strict';
import test from 'node:test';
import {finishBotRevocation} from '../src/bot-revocation.ts';
function fixture(){const data=new Map();let alarm;return {data,storage:{get:async k=>structuredClone(data.get(k)),put:async(k,v)=>data.set(k,structuredClone(v)),delete:async k=>data.delete(k),setAlarm:async t=>alarm=t},getAlarm:()=>alarm};}
test("Bot revocation persists intent before SQL and retries provider failure without restoring access",async()=>{
 const f=fixture(),events=[],input={id:crypto.randomUUID(),subject:crypto.randomUUID()};let fail=true;
 const deps={revokeSql:async()=>{assert.ok(f.data.has('revocation'));events.push('sql');return {providerGrantId:'fixture-grant'};},revokeProvider:async()=>{events.push('provider');if(fail)throw new Error('provider unavailable');}};
 assert.equal(await finishBotRevocation(f.storage,deps,input),true);assert.deepEqual(events,['sql','provider']);assert.ok(f.getAlarm());assert.equal(f.data.get('revocation').grantId,'fixture-grant');
 await assert.rejects(finishBotRevocation(f.storage,deps,{...input,subject:crypto.randomUUID()}));
 fail=false;assert.equal(await finishBotRevocation(f.storage,deps),false);assert.deepEqual(events,['sql','provider','provider']);assert.equal(f.data.has('revocation'),false);
});
test("Bot revocation never reaches provider after SQL failure and missing rows leak no grant",async()=>{
 const f=fixture();let called=false;
 const deps={revokeSql:async()=>{throw new Error('SQL unavailable')},revokeProvider:async()=>{called=true}};
 await assert.rejects(finishBotRevocation(f.storage,deps,{id:crypto.randomUUID(),subject:crypto.randomUUID()}));assert.equal(called,false);assert.ok(f.data.has('revocation'));
 assert.equal(await finishBotRevocation(f.storage,{...deps,revokeSql:async()=>null}),false);assert.equal(called,false);assert.equal(f.data.has('revocation'),false);
});

test("refresh reuse retains audit intent after provider cleanup and retries past the normal expiry", async () => {
 const f=fixture(), input={id:crypto.randomUUID(),subject:crypto.randomUUID(),expectedGrantId:'trusted-grant'};
 const events=[];let auditFails=true;
 const deps={revokeSql:async(_s,_i,expected)=>{assert.equal(expected,input.expectedGrantId);events.push('sql');return{providerGrantId:expected}},revokeProvider:async()=>events.push('provider'),recordAudit:async()=>{events.push('audit');if(auditFails)throw Error('audit unavailable')}};
 assert.equal(await finishBotRevocation(f.storage,deps,input),true);
 assert.ok(f.data.has('revocation'));
 const intent=f.data.get('revocation');intent.until=Date.now()-1;f.data.set('revocation',intent);
 auditFails=false;
 assert.equal(await finishBotRevocation(f.storage,deps),false);
 assert.deepEqual(events,['sql','provider','audit','audit']);
 assert.equal(f.data.has('revocation'),false);
});

test("refresh reuse never deletes a different provider grant or loses audit while provider is unavailable",async()=>{
 const f=fixture(), input={id:crypto.randomUUID(),subject:crypto.randomUUID(),expectedGrantId:'trusted-grant'};
 let provider=0,audit=0;
 const deps={revokeSql:async()=>({providerGrantId:'other-grant'}),revokeProvider:async()=>{provider++;throw Error('provider unavailable')},recordAudit:async()=>audit++};
 await assert.rejects(finishBotRevocation(f.storage,deps,input));assert.equal(provider,0);assert.equal(audit,0);
 assert.equal(await finishBotRevocation(f.storage,{...deps,revokeSql:async()=>({providerGrantId:'trusted-grant'})}),true);
 assert.equal(audit,1);assert.ok(f.data.has('revocation'));
 assert.equal(await finishBotRevocation(f.storage,{...deps,revokeProvider:async()=>{provider++}}),false);
 assert.equal(audit,1);
});

test('refresh audit recovers the post-SQL progress gap even after withdrawal removed the connection',async()=>{
 const f=fixture(),input={id:crypto.randomUUID(),subject:crypto.randomUUID(),expectedGrantId:'verified-old-grant'},events=[];
 f.data.set('revocation',{...input,until:Date.now()+1000});
 assert.equal(await finishBotRevocation(f.storage,{
  revokeSql:async()=>null,
  revokeProvider:async(id,grant)=>{assert.equal(id,input.id);assert.equal(grant,input.expectedGrantId);events.push('provider')},
  recordAudit:async()=>events.push('audit'),
 }),false);
 assert.deepEqual(events,['provider','audit']);assert.equal(f.data.has('revocation'),false);
});

test('a crash after audit commit but before DO completion safely replays the same event',async()=>{
 const f=fixture(),put=f.storage.put,ids=new Set();let fail=true,calls=0;
 f.storage.put=async(k,v)=>{if(k==='revocation'&&v.auditCompleted&&fail){fail=false;throw Error('fixture progress crash')}return put(k,v)};
 const input={id:crypto.randomUUID(),subject:crypto.randomUUID(),expectedGrantId:'verified-grant'};
 const deps={revokeSql:async()=>({providerGrantId:input.expectedGrantId}),revokeProvider:async()=>{},recordAudit:async id=>{calls++;ids.add(id)}};
 assert.equal(await finishBotRevocation(f.storage,deps,input),true);
 assert.equal(f.data.get('revocation').auditCompleted,undefined);
 assert.equal(await finishBotRevocation(f.storage,deps),false);
 assert.equal(calls,2);assert.equal(ids.size,1);assert.equal(f.data.has('revocation'),false);
});
