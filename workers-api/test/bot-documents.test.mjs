import assert from 'node:assert/strict';
import test from 'node:test';
import { documentListSchema, documentGetSchema, queryBotDocuments, queryBotDocument, BotDocumentError } from '../src/bot-documents.ts';
import { encodeBotDocumentCursor, decodeBotDocumentCursor, encodeBotCursor } from '../src/bot-cursor.ts';
const session = { kind: 'bot', userId: '42', subject: crypto.randomUUID(), connectionId: crypto.randomUUID(), scopes: ['documents:read'] };
const token = { ...session, issuer:'https://issuer.example',resource:'https://worker.example/mcp',clientId:'fixture',providerGrantId:'grant',consentVersion:1 };
const secret='fixture-cursor-key-'.repeat(3);
const row={id:'8',title:'draft',status:'draft',project_id:null,updated_at:'2026-11-14T00:00:00.000000Z',version:'1:2026-11-14T00:00:00.000000Z',body:'fixture body',body_bytes:12};

test('Document read input is bounded and defaults to drafts without accepting owner overrides',()=>{
  assert.deepEqual(documentListSchema.parse({}),{status:'draft',limit:20});
  for(const input of [{limit:0},{limit:51},{limit:1.1},{user_id:'42'},{cursor:''},{cursor:'x'.repeat(2049)},{status:'private'},{project_id:'01'}])
    assert.equal(documentListSchema.safeParse(input).success,false);
  for(const input of [{id:'0'},{id:'9223372036854775808'},{id:'8',user_id:'42'}])assert.equal(documentGetSchema.safeParse(input).success,false);
});

test('Document list excludes body at SQL and DTO boundaries and applies owner/project filters',async()=>{
  const calls=[];const client={async query(sql,values){
    if (sql.includes("AS lineage")) return { rows: [{lineage:false}] };
    calls.push({sql,values});
    return {rows:[{...row,body:'must not leave fixture',excerpt:'must not leave fixture'}]};}};
  const page=await queryBotDocuments(client,session,documentListSchema.parse({}));
  assert.equal(page.items[0].id,'8');assert.equal(page.has_more,false);
  assert.doesNotMatch(calls[0].sql,/excerpt|body/i);assert.match(calls[0].sql,/d\.user_id = \$1/);assert.match(calls[0].sql,/p\.user_id = \$1/);
  assert.deepEqual(calls[0].values,['42',null,'draft',null,21]);
  assert.ok(!JSON.stringify(page).includes('must not leave fixture'));assert.ok(!('body' in page.items[0]));
});

test('Document read requires its distinct scope even for a draft-creating connection',async()=>{
  let calls=0;const client={async query(){calls++;return {rows:[row]};}};
  for(const scopes of [[],['tasks:read'],['documents:draft:create'],['bot_requests:read']]){
    await assert.rejects(queryBotDocument(client,{...session,scopes},documentGetSchema.parse({id:'8'})));
    await assert.rejects(queryBotDocuments(client,{...session,scopes},documentListSchema.parse({})));
  }
  assert.equal(calls,0);
});

test('Document get returns the owner body, masks unavailable targets, and rejects bodies over 64KiB without truncation',async()=>{
  const calls=[];let rows=[row];const client={async query(sql,values){
    if (sql.includes("AS lineage")) return { rows: [{lineage:false}] };
    calls.push({sql,values});
    return {rows};}};
  assert.equal((await queryBotDocument(client,session,{id:'8'})).body,row.body);
  assert.match(calls[0].sql,/CASE WHEN octet_length/);assert.match(calls[0].sql,/d\.user_id = \$1/);assert.match(calls[0].sql,/p\.user_id = \$1/);
  rows=[];await assert.rejects(queryBotDocument(client,session,{id:'9'}),e=>e instanceof BotDocumentError&&e.code==='target_unavailable');
  for(const body of ['x'.repeat(65536),'あ'.repeat(21845)+'x','😀'.repeat(16384)]){
    rows=[{...row,body,body_bytes:new TextEncoder().encode(body).length}];assert.equal((await queryBotDocument(client,session,{id:'8'})).body,body);
  }
  rows=[{...row,body:null,body_bytes:65537}];await assert.rejects(queryBotDocument(client,session,{id:'8'}),e=>e.code==='document_too_large');
});

test('Document cursor binds the tool, connection, grant and filters',async()=>{
  const input=documentListSchema.parse({limit:1});const cursor=await encodeBotDocumentCursor(secret,token,input,'8');
  assert.equal(await decodeBotDocumentCursor(secret,token,{...input,cursor}),'8');
  for(const changed of [{...token,connectionId:crypto.randomUUID()},{...token,subject:crypto.randomUUID()},{...token,providerGrantId:'other'},{...token,consentVersion:2},{...token,scopes:['tasks:read']}])
    await assert.rejects(decodeBotDocumentCursor(secret,changed,{...input,cursor}));
  await assert.rejects(decodeBotDocumentCursor(secret,token,{...input,limit:2,cursor}));
  await assert.rejects(decodeBotDocumentCursor(secret,token,{...input,status:'published',cursor}));
  const taskCursor=await encodeBotCursor(secret,token,{limit:1},'8');
  await assert.rejects(decodeBotDocumentCursor(secret,token,{...input,cursor:taskCursor}));
  await assert.rejects(decodeBotDocumentCursor(secret,token,{...input,cursor:cursor.slice(0,-4)+'AAAA'}));
});
