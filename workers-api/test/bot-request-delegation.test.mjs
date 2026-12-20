import assert from 'node:assert/strict';
import test from 'node:test';
import { createMcpBotRequest } from '../src/bot-requests.ts';
import { availableBotScopes } from '../src/bot-auth.ts';
import { decodeBotRequestCursor, encodeBotRequestCursor } from '../src/bot-cursor.ts';
const sender=crypto.randomUUID(), destination=crypto.randomUUID(), operation=crypto.randomUUID();
const session={kind:'bot',subject:crypto.randomUUID(),userId:'42',connectionId:sender,scopes:['bot_requests:create','tasks:read']};
const input={client_operation_id:operation,assignee_slot:'muse',source_kind:'task',source_id:'8',expected_source_version:'1:2026-11-14T00:00:00.000000Z',operation:'create_document_draft',instruction:'fixture request'};
function fixture(){
  const calls=[];return {calls,client:{async query(sql,values){calls.push({sql,values});
    if(/FROM bot_assignee_routes/.test(sql))return {rows:[{connection_id:destination}]};
    if(/SELECT id FROM bot_connections/.test(sql))return {rows:[{id:destination}]};
    if(/SELECT project_id::text FROM tasks/.test(sql))return {rows:[{project_id:null}]};
    if(/SELECT CASE WHEN/.test(sql))return {rows:[{title:'fixture',version:input.expected_source_version,status:'pending',snapshot_bytes:7}]};
    if(/prepare_bot_request_creation/.test(sql))return {rows:[{capacity_available:true}]};
    if(/INSERT INTO bot_requests/.test(sql))return {rows:[{id:crypto.randomUUID(),state:'pending',source_id:'8'}]};
    return {rows:[]};
  }}};
}

test('MCP request creation requires explicit consent, source read scope and server-side Muse routing',async()=>{
  for(const scopes of [[],['bot_requests:read'],['bot_requests:create']]){
    const f=fixture();await assert.rejects(createMcpBotRequest(f.client,{...session,scopes},input));assert.equal(f.calls.length,0);
  }
  const f=fixture();const saved=await createMcpBotRequest(f.client,session,input);
  assert.equal(saved.state,'pending');assert.equal(saved.replayed,false);
  assert.equal(f.calls.some(c=>/^(BEGIN|COMMIT)$/.test(c.sql)),false);
  const inserted=f.calls.find(c=>/INSERT INTO bot_requests/.test(c.sql));
  assert.match(inserted.sql,/requester_connection_id/);assert.ok(inserted.values.includes(sender));assert.ok(inserted.values.includes(destination));
  assert.ok(f.calls.some(c=>/prepare_bot_request_creation/.test(c.sql)));
  assert.ok(f.calls.filter(c=>/fingerprint FROM bot_requests/.test(c.sql)).every(c=>/requester_connection_id/.test(c.sql)&&c.values.includes(sender)));
});

test('MCP callers cannot supply owner, requester, destination, an unbound slot, or public operations',async()=>{
  for(const changes of [{user_id:'42'},{requester_connection_id:sender},{connection_id:destination},{assignee_slot:'grok'},{operation:'publish_document'},{approved:true}]){
    const f=fixture();await assert.rejects(createMcpBotRequest(f.client,session,{...input,...changes}));assert.equal(f.calls.length,0);
  }
  const f=fixture();f.client.query=async(sql,values)=>{f.calls.push({sql,values});return {rows:[]};};
  await assert.rejects(createMcpBotRequest(f.client,session,input),e=>e.code==='assignee_unconfigured');
  assert.equal(f.calls.some(c=>/INSERT INTO/.test(c.sql)),false);
});

test('new scopes are unavailable until their independent exact flags and existing planes are enabled',()=>{
  const env={MCP_ENABLED:'true',MCP_READ_ENABLED:'true',MCP_WRITE_ENABLED:'true',MCP_AUDIT_POLICY_APPROVED:'true',MCP_RATE_WRITE:{},MCP_BOT_REQUESTS_ENABLED:'true',BOT_REQUEST_ASSIGNEES_ENABLED:'true',BOT_REQUEST_MUSE_ENABLED:'true'};
  assert.equal(availableBotScopes(env).includes('documents:read'),false);assert.equal(availableBotScopes(env).includes('bot_requests:create'),false);
  Object.assign(env,{MCP_DOCUMENT_READ_ENABLED:'true',MCP_BOT_REQUEST_CREATE_ENABLED:'true'});
  assert.equal(availableBotScopes(env).includes('documents:read'),true);assert.equal(availableBotScopes(env).includes('bot_requests:create'),true);
  for(const key of ['MCP_ENABLED','MCP_READ_ENABLED','MCP_WRITE_ENABLED','MCP_AUDIT_POLICY_APPROVED','MCP_BOT_REQUESTS_ENABLED','BOT_REQUEST_ASSIGNEES_ENABLED','BOT_REQUEST_MUSE_ENABLED','MCP_BOT_REQUEST_CREATE_ENABLED'])
    assert.equal(availableBotScopes({...env,[key]:'false'}).includes('bot_requests:create'),false,key);
});

test('sent request cursor is not usable for received requests or a different sender',async()=>{
  const token={...session,issuer:'https://issuer.example',resource:'https://worker.example/mcp',clientId:'fixture',providerGrantId:'grant',consentVersion:1};
  const secret='cursor-fixture-secret-'.repeat(3), input={view:'completed',direction:'sent',limit:20};
  const last={at:'2026-11-14T00:00:00.000000Z',id:crypto.randomUUID()};
  const cursor=await encodeBotRequestCursor(secret,token,input,last);
  assert.deepEqual(await decodeBotRequestCursor(secret,token,{...input,cursor}),last);
  await assert.rejects(decodeBotRequestCursor(secret,token,{...input,direction:'received',cursor}));
  await assert.rejects(decodeBotRequestCursor(secret,{...token,connectionId:crypto.randomUUID()},{...input,cursor}));
});

test('MCP creation cannot choose an automatic source attachment',async()=>{
  for(const source_kind of ['task','document']){
    const f=fixture();await assert.rejects(createMcpBotRequest(f.client,{...session,scopes:[...session.scopes,'documents:read']},{...input,source_kind,include_source_text:true}));
    assert.equal(f.calls.length,0);
  }
});
