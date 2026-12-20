import assert from 'node:assert/strict';
import test from 'node:test';
import { createSheetTemplate, parseSheetData, sheetMarkdown, sheetSummary } from '../../shared/document-sheet.ts';

test('Instagram and custom sheets start empty with stable typed columns',()=>{
 for(const kind of ['instagram','custom']) {
  const sheet=createSheetTemplate(kind);
  assert.equal(sheet.rows.length,0);
  assert.equal(parseSheetData(sheet).columns[0].role,'title');
  assert.equal(new Set(sheet.columns.map(c=>c.id)).size,sheet.columns.length);
 }
});
test('all six cell types validate and values are not executable content',()=>{
 const sheet=createSheetTemplate('instagram'),text=sheet.columns[0],status=sheet.columns[1],due=sheet.columns[2],url=sheet.columns[3];
 sheet.rows.push({id:crypto.randomUUID(),cells:{[text.id]:'<script>test</script>',[status.id]:'完了',[due.id]:'2026-11-26T03:00:00Z',[url.id]:'https://example.com/post'}});
 const result=parseSheetData(sheet);
 assert.equal(result.rows[0].cells[text.id],'<script>test</script>');
 assert.deepEqual(sheetSummary(result),{total:1,todo:0,inProgress:0,done:1});
 assert.ok(sheetMarkdown(result).includes('投稿タイトル'));
 assert.ok(!sheetMarkdown(result).includes('<script>'));
 for(const bad of ['javascript:alert(1)','data:text/html,bad','//example.com']) {
  sheet.rows[0].cells[url.id]=bad; assert.throws(()=>parseSheetData(sheet));
 }
});
test('unknown fields, duplicate IDs, excess dimensions, invalid dates and cell types are rejected',()=>{
 const sheet=createSheetTemplate('instagram');
 assert.throws(()=>parseSheetData({...sheet,user_id:'7'}));
 assert.throws(()=>parseSheetData({...sheet,columns:[sheet.columns[0],sheet.columns[0]]}));
 assert.throws(()=>parseSheetData({...sheet,columns:Array.from({length:21},()=>({...sheet.columns[0],id:crypto.randomUUID()}))}));
 const due=sheet.columns.find(c=>c.role==='due');
 sheet.rows=[{id:crypto.randomUUID(),cells:{[sheet.columns[0].id]:'A',[due.id]:'2026-02-30T00:00:00Z'}}];
 assert.throws(()=>parseSheetData(sheet));
 sheet.rows[0].cells[due.id]='2026-11-25T00:00:00Z';
 sheet.rows[0].cells['__proto__']='bad'; // harmless prototype assignment is not a valid cell ID either
 assert.throws(()=>parseSheetData({...sheet,rows:[{...sheet.rows[0],cells:{...sheet.rows[0].cells,unknown:'bad'}}]}));
});
test('numbers and checkboxes reject coercion and the model does not mutate the caller',()=>{
 const sheet=createSheetTemplate('custom');
 const n={id:crypto.randomUUID(),name:'数値',type:'number'},b={id:crypto.randomUUID(),name:'チェック',type:'checkbox'};
 sheet.columns.push(n,b);
 sheet.rows=[{id:crypto.randomUUID(),cells:{[sheet.columns[0].id]:'項目',[n.id]:12.5,[b.id]:true}}];
 const before=JSON.stringify(sheet),parsed=parseSheetData(sheet);
 assert.equal(JSON.stringify(sheet),before);
 assert.equal(parsed.rows[0].cells[n.id],12.5);
 for(const bad of [NaN,Infinity,'12.5']) { sheet.rows[0].cells[n.id]=bad;assert.throws(()=>parseSheetData(sheet)); }
 sheet.rows[0].cells[n.id]=null;sheet.rows[0].cells[b.id]='true';assert.throws(()=>parseSheetData(sheet));
});

test('CSV preserves all columns, rows, commas, quotes and embedded CRLF safely',async()=>{
 const {sheetCsv,createSheetTemplate}=await import('../../shared/document-sheet.ts');
 const data=createSheetTemplate('custom');data.columns[0].name='名,称';
 data.rows=[{id:crypto.randomUUID(),cells:{[data.columns[0].id]:'行"1\r\n続き',[data.columns[1].id]:'未着手',[data.columns[2].id]:null}}];
 assert.equal(sheetCsv(data),'"名,称","ステータス","期日"\r\n"行""1\r\n続き","未着手",""\r\n');
 data.rows[0].cells[data.columns[0].id]='=HYPERLINK("bad")';assert.ok(sheetCsv(data).includes('"\'=HYPERLINK(""bad"")"'));
});

test('UTF-8 CSV round-trips Japanese headers and every typed row with an independent CSV reader',async()=>{
 const {sheetCsv}=await import('../../shared/document-sheet.ts');
 const data=createSheetTemplate('custom');
 data.columns=[{...data.columns[0],name:'項目名（日本語）'},
  {id:crypto.randomUUID(),name:'説明, "引用"',type:'text'},
  {id:crypto.randomUUID(),name:'金額',type:'number'},
  {id:crypto.randomUUID(),name:'確認済み',type:'checkbox'}];
 const values=[['資料📚','1行目\r\n2行目, "引用"',-12.5,false],['=SUM(1,2)','次の行\n日本語',0,true],['空欄',null,null,null]];
 data.rows=values.map(row=>({id:crypto.randomUUID(),cells:Object.fromEntries(data.columns.map((column,i)=>[column.id,row[i]]))}));
 const encoded=new TextEncoder().encode('\uFEFF'+sheetCsv(parseSheetData(data)));
 const csv=new TextDecoder('utf-8',{fatal:true}).decode(encoded),rows=[];
 // Read quoted fields as tokens rather than splitting physical lines/commas.
 const token=/("(?:[^"]|"")*"|[^,\r\n]*)(,|\r\n|$)/gy;let row=[],offset=0;
 while(offset<csv.length){
  const match=token.exec(csv);assert.ok(match);assert.equal(match.index,offset);
  row.push(match[1].startsWith('"')?match[1].slice(1,-1).replace(/""/g,'"'):match[1]);
  if(match[2]!==','){rows.push(row);row=[]}
  offset=token.lastIndex;
 }
 assert.deepEqual(rows,[data.columns.map(c=>c.name),
  ['資料📚','1行目\r\n2行目, "引用"','-12.5','false'],["'=SUM(1,2)",'次の行\n日本語','0','true'],['空欄','','','']]);
 assert.deepEqual([...encoded.slice(0,3)],[239,187,191]);
});

test('row links use existing URL cells, max one per kind and strict local routes',async()=>{
 const {withSheetRowLinks,SHEET_LINK_COLUMNS,sheetLinkId}=await import('../../shared/document-sheet.ts');
 const sheet=createSheetTemplate('post-record'),row={id:crypto.randomUUID(),cells:{[sheet.columns[0].id]:'企画'}};sheet.rows=[row];
 const linked=withSheetRowLinks(sheet,row.id,'2','3','https://app.example');
 assert.equal(linked.rows[0].cells[SHEET_LINK_COLUMNS.document],'https://app.example/documents/2');
 assert.equal(linked.rows[0].cells[SHEET_LINK_COLUMNS.task],'https://app.example/tasks/3');
 assert.equal(linked.columns.filter(c=>c.type==='url').length,3);
 assert.equal(sheetLinkId('https://foreign.example/documents/2','document',['https://app.example']),null);
 for(const url of ['https://app.example/documents/2?x=1','https://user:pass@app.example/documents/2','https://app.example/tasks/2','https://app.example/documents/9223372036854775808']) assert.equal(sheetLinkId(url,'document',['https://app.example']),null);
 assert.throws(()=>parseSheetData({...linked,columns:[...linked.columns,{id:SHEET_LINK_COLUMNS.document.toUpperCase(),name:'duplicate',type:'url'}]}));
 assert.throws(()=>parseSheetData({...linked,columns:linked.columns.map(c=>c.id===SHEET_LINK_COLUMNS.task?{...c,type:'text'}:c)}));
 assert.equal(parseSheetData(linked).rows.length,1);
});
