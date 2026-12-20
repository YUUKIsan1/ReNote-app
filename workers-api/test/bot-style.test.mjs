import assert from 'node:assert/strict';
import test from 'node:test';
import { styleSettingsSchema, trimStyleText, styleMetrics, queryBotStyleNote, readBrowserStyleSettings, saveBrowserStyleSettings, BotStyleUnavailableError } from '../src/bot-style.ts';
const bot={kind:'bot',userId:'42',subject:crypto.randomUUID(),connectionId:crypto.randomUUID(),scopes:['documents:read']};
const browser={kind:'browser',subject:bot.subject,claims:{}};
test('style settings only accepts a nonempty bounded partial selection, never owner/content overrides',()=>{
 for(const bad of [{},{user_id:'2'},{body:'secret'},{style_document_id:2},{style_document_id:'0'},{metrics_sheet_id:'9223372036854775808'}]) assert.equal(styleSettingsSchema.safeParse(bad).success,false);
 for(const good of [{style_document_id:'2'},{metrics_sheet_id:null},{style_document_id:null,metrics_sheet_id:'3'}])assert.equal(styleSettingsSchema.safeParse(good).success,true);
});
test('16KiB prefix never cuts Unicode and reports original UTF-8 bytes',()=>{
 for(const text of ['a'.repeat(16384),'😀'.repeat(5000),'あ'.repeat(6000),'"\\\n'.repeat(9000)]){
  const result=trimStyleText(text);assert.ok(Buffer.byteLength(result.body)<=16384);assert.equal(result.body_bytes,Buffer.byteLength(text));
  assert.equal(result.truncated,Buffer.byteLength(text)>16384);assert.equal(text.startsWith(result.body),true);assert.ok(!result.body.includes('\uFFFD'));
 }
});
function sheet(n=25,large=false){const id=crypto.randomUUID(),body=crypto.randomUUID();return {version:1,columns:[{id,name:'項目名',type:'text',role:'title'},{id:body,name:'本文',type:'text'}],rows:Array.from({length:n},(_,i)=>({id:crypto.randomUUID(),cells:{[id]:'row-'+i,[body]:large?'😀'.repeat(800):null}}))};}
test('metrics returns newest 20 rows in reverse saved order; only complete rows fit 16KiB',()=>{
 const data=sheet();const small=styleMetrics(data);assert.equal(small.rows.length,20);assert.equal(Object.values(small.rows[0].cells)[0],'row-24');assert.equal(small.total_rows,25);assert.equal(small.truncated,false);
 const large=styleMetrics(sheet(25,true));assert.ok(large.rows.length<20);assert.equal(large.truncated,true);assert.ok(Buffer.byteLength(JSON.stringify({columns:large.columns,rows:large.rows}))<=16384);
 assert.ok(large.original_bytes>16384);assert.equal(large.columns[0].name,'項目名');
});
test('no scope never queries; absent SQL has empty MCP result and browser preparation state',async()=>{
 let calls=0;const c={async query(sql){calls++;if(sql.includes('AS ready'))return {rows:[{ready:false}]};if(sql.includes('SELECT u.id::text'))return {rows:[{id:'42'}]};return {rows:[]};}};
 await assert.rejects(queryBotStyleNote(c,{...bot,scopes:[]}));assert.equal(calls,0);
 assert.deepEqual(await queryBotStyleNote(c,bot),{style_note:null,metrics:null,recent_feedback:[]});
 await assert.rejects(readBrowserStyleSettings(c,browser),BotStyleUnavailableError);
});
test('MCP input is from settings only, owner/project/format rechecked and feedback whitelist enforced',async()=>{
 const calls=[];const c={async query(sql,values){calls.push({sql,values});
  if(sql.includes('AS ready'))return {rows:[{ready:true}]};
  if(sql.includes('FROM bot_style_settings s'))return {rows:[{style_document_id:'8',metrics_sheet_id:'9'}]};
  if(sql.includes('FROM documents d'))return {rows:[{id:'8',title:'style',body:'😀'.repeat(5000),body_bytes:20000,version:'1:stamp'}]};
  if(sql.includes('read_bot_style_metrics'))return {rows:[{id:'9',title:'数字',data:sheet()}]};
  if(sql.includes('read_bot_style_feedback'))return {rows:[{decision:'redo',note:'短く',created_at:new Date(0),result_title:'成果',instruction:'PRIVATE'}]};
  return {rows:[]};}};
 const result=await queryBotStyleNote(c,bot);assert.equal(result.style_note.truncated,true);assert.equal(result.metrics.rows.length,20);
 assert.equal(result.recent_feedback[0].note,'短く');assert.ok(!JSON.stringify(result).includes('PRIVATE'));
 assert.ok(calls.some(c=>c.sql.includes("content_format='page'")&&c.sql.includes('p.user_id=d.user_id')));
 assert.ok(calls.some(c=>c.sql.includes("read_bot_style_metrics()")));
});
test('settings save masks foreign/wrong-format targets without writing; partial updates keep other field',async()=>{
 const calls=[];let valid=false;
 const c={async query(sql,values){calls.push({sql,values});
  if(sql.includes('SELECT u.id::text'))return {rows:[{id:'42'}]};
  if(sql.includes('AS ready'))return {rows:[{ready:true}]};
  if(sql.startsWith('SELECT id FROM documents'))return {rows:valid?[{id:'8'}]:[]};
  return {rows:[]};}};
 await assert.rejects(saveBrowserStyleSettings(c,browser,{style_document_id:'8'}),e=>e.code==='style_target_unavailable');
 assert.equal(calls.filter(c=>c.sql.startsWith('INSERT')).length,0);
 valid=true;await saveBrowserStyleSettings(c,browser,{style_document_id:'8'});
 const write=calls.find(c=>c.sql.startsWith('INSERT'));assert.match(write.sql,/style_document_id=EXCLUDED.style_document_id/);assert.doesNotMatch(write.sql,/metrics_sheet_id=EXCLUDED/);
});

test('invalid metrics JSON omits only metrics while valid style and feedback survive; DB failures propagate',async()=>{
 let brokenDb=false;
 const c={async query(sql){
  if(sql.includes('AS ready'))return{rows:[{ready:true}]};
  if(sql.includes('FROM bot_style_settings'))return{rows:[{style_document_id:'8',metrics_sheet_id:'9'}]};
  if(sql.includes('FROM documents d'))return{rows:[{id:'8',title:'style',body:'valid body',body_bytes:10,version:'1:stamp'}]};
  if(sql.includes('read_bot_style_metrics')){if(brokenDb)throw Error('database unavailable');return{rows:[{id:'9',title:'metrics',data:{version:1,columns:[],rows:[]}}]};}
  if(sql.includes('read_bot_style_feedback'))return{rows:[{decision:'accepted',note:null,created_at:new Date(0),result_title:'result'}]};
  return{rows:[]};
 }};
 const result=await queryBotStyleNote(c,bot);assert.equal(result.metrics,null);assert.equal(result.style_note.body,'valid body');assert.equal(result.recent_feedback.length,1);
 brokenDb=true;await assert.rejects(queryBotStyleNote(c,bot),/database unavailable/);
});
