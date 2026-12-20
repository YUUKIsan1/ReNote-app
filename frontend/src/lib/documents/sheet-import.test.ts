import assert from 'node:assert/strict'
import {test} from 'node:test'
import {spawnSync} from 'node:child_process'
import {createSheetTemplate,parseSheetData,sheetCsv} from '../../../../shared/document-sheet.ts'
import {sheetTsv} from './sheet-tsv.ts'
import {parseDelimited,detectDelimiter,decodeSheetFile,prepareSheetImport,importLocalDate} from './sheet-import.ts'
const plan=(text:string,options:Parameters<typeof prepareSheetImport>[1]={})=>prepareSheetImport(text,options)
const values=(text:string,options:Parameters<typeof prepareSheetImport>[1]={})=>{
 const p=plan(text,options);assert.deepEqual(p.errors,[]);assert.ok(p.data);return p.data.rows.map(row=>p.data!.columns.map(c=>row.cells[c.id]))
}
test('CSV and TSV retain quoted separators, newlines, quotes, and line endings',()=>{
 assert.deepEqual(parseDelimited('a,b\r\n"x,y","a\n""b"""\r\n',','),[['a','b'],['x,y','a\n"b"']])
 assert.deepEqual(parseDelimited('a\tb\n"x\ty"\t"a\r\nb"\n','\t'),[['a','b'],['x\ty','a\r\nb']])
 assert.equal(detectDelimiter('a\tb\n"x,y"\tz'),'\t');assert.equal(detectDelimiter('"a\tb",c\nx,y'),',')
})
test('malformed quoting never quietly loses cells',()=>{
 for(const text of ['a,"unterminated','a,"x"tail','a,ab"cd'])assert.throws(()=>parseDelimited(text,','),/引用符/)
})
test('BOM UTF-8 and Shift_JIS decode, invalid bytes produce conversion guidance',()=>{
 assert.equal(decodeSheetFile(new TextEncoder().encode('\uFEFF項目,内容')).text,'項目,内容')
 assert.equal(decodeSheetFile(new Uint8Array([0x96,0xbc,0x91,0x4f,0x2c,0x61])).text,'名前,a')
 assert.throws(()=>decodeSheetFile(new Uint8Array([0x81])),/UTF-8/)
})
test('Google pasted TSV, generated headers, blank records and title policy are visible',()=>{
 const p=plan('名前\t内容\n一つ\t本文\n\t補完\n\t\n');assert.equal(p.blankRows,1);assert.equal(p.emptyTitles,1)
 assert.deepEqual(values('名前\t内容\n一つ\t本文\n\t補完'),[['一つ','本文'],['（無題）','補完']])
 assert.deepEqual(values('名前\t内容\n一つ\t本文\n\t補完',{emptyTitle:'skip'}),[['一つ','本文']])
 const noHeader=plan('一つ\t本文',{header:false});assert.deepEqual(noHeader.columns.map(c=>c.name),['列1','列2']);assert.equal(noHeader.data?.rows.length,1)
})
test('inference supports all six types and safely keeps identifiers as text',()=>{
 const p=plan('項目,数,日時,チェック,URL,種類,コード\n一つ,12,2026/12/10,true,https://example.com,a,001\n二つ,13,2026-12-10 9:00,FALSE,https://example.com/b,a,002')
 assert.deepEqual(p.errors,[]);assert.deepEqual(p.columns.map(c=>c.type),['text','number','datetime','checkbox','url','select','text'])
 assert.equal(p.data?.rows[0].cells[p.data.columns[3].id],true)
 assert.deepEqual(values('項目,数\na,9007199254740993'),[['a','9007199254740993']])
})
test('local calendar dates are validated without rollover; ISO Z remains UTC',()=>{
 const d=new Date(2026,11,10,9,0);assert.equal(importLocalDate('2026-12-10 9:00'),d.toISOString())
 assert.equal(importLocalDate('2026/12/10'),new Date(2026,11,10).toISOString())
 assert.equal(importLocalDate('2026-12-10T00:00:00.000Z'),'2026-12-10T00:00:00.000Z')
 for(const s of ['2026/2/30','2026-13-01','2026-12-10 24:00','2026-02-30T00:00:00Z'])assert.equal(importLocalDate(s),null)
 const p=plan('項目,日時\na,2026/2/30',{types:{1:'datetime'}});assert.match(p.errors.join(' '),/2行.*日時/)
})
test('formula protection round trips once and literal apostrophes can be kept',()=>{
 const data=createSheetTemplate('custom');data.columns=data.columns.slice(0,1);data.rows=[{id:crypto.randomUUID(),cells:{[data.columns[0].id]:'=SUM(1)'}}]
 for(let n=0;n<3;n++){const p=plan(sheetCsv(data));assert.deepEqual(p.errors,[]);data.rows=p.data!.rows;data.columns=p.data!.columns;assert.equal(data.rows[0].cells[data.columns[0].id],'=SUM(1)')}
 assert.deepEqual(values('項目\n\'=SUM(1)',{restoreFormula:false}),[["'=SUM(1)"]]);assert.deepEqual(values("項目\n'literal"),[["'literal"]])
})
test('new sheet type overrides retain exact string values and select options',()=>{
 assert.deepEqual(values('項目,数\na,42',{types:{1:'text'}}),[['a','42']])
 const p=plan('項目,色\na,赤\nb,青',{types:{1:'select'}});assert.deepEqual(p.data?.columns[1].options,['赤','青'])
 assert.match(plan('項目,色\n'+Array.from({length:31},(_,i)=>`a${i},色${i}`).join('\n'),{types:{1:'select'}}).errors.join(' '),/30/)
})
test('append maps names, preserves existing IDs/types and keeps old rows',()=>{
 const existing=createSheetTemplate('custom');existing.rows=[{id:crypto.randomUUID(),cells:{[existing.columns[0].id]:'元の行'}}]
 const p=plan('期日,項目名,ステータス\n2026/12/10,追加,未着手',{existing,mode:'append'});assert.deepEqual(p.errors,[])
 assert.deepEqual(p.data?.columns,existing.columns);assert.equal(p.data?.rows.length,2);assert.deepEqual(p.data?.rows[0],parseSheetData(existing).rows[0]);assert.equal(p.data?.rows[1].cells[existing.columns[0].id],'追加')
})
test('unmatched/duplicate append mappings and invalid typed values require explicit resolution',()=>{
 const existing=createSheetTemplate('custom')
 assert.match(plan('項目名,不明\na,x',{existing,mode:'append'}).errors.join(' '),/対応/)
 assert.deepEqual(plan('項目名,不明\na,x',{existing,mode:'append',mapping:{1:null}}).errors,[])
 assert.match(plan('項目名,ステータス\na,未知',{existing,mode:'append'}).errors.join(' '),/ステータス/)
 assert.deepEqual(plan('項目名,ステータス\na,未知',{existing,mode:'append',mapping:{1:null}}).errors,[])
 assert.match(plan('項目名,項目名\na,b',{existing,mode:'append'}).errors.join(' '),/重複/)
})
test('limits identify overflow and only explicit exclusions reduce the input',()=>{
 const rows='項目\n'+Array.from({length:201},(_,i)=>`行${i}`).join('\n');assert.match(plan(rows).errors.join(' '),/201.*200/);assert.equal(plan(rows).data,null)
 assert.equal(plan(rows,{limitRows:200}).data?.rows.length,200);assert.equal(plan(rows,{limitRows:200}).excludedRows,1)
 const cols=Array.from({length:21},(_,i)=>`列${i}`).join(',')+'\n'+Array.from({length:21},(_,i)=>`値${i}`).join(',');assert.match(plan(cols).errors.join(' '),/21.*20/)
 assert.equal(plan(cols,{excludedColumns:[20]}).data?.columns.length,20)
 assert.match(plan('項目,本文\na,'+'x'.repeat(4097)).errors.join(' '),/2行.*4096/)
 assert.match(plan('a'.repeat(61)+'\nb').errors.join(' '),/60/)
 const big='項目,本文\n'+Array.from({length:100},(_,i)=>`行${i},${'あ'.repeat(3000)}`).join('\n');assert.match(plan(big).errors.join(' '),/512/)
})
test('append checks combined row/byte limits, not only incoming data',()=>{
 const existing=createSheetTemplate('custom');existing.rows=Array.from({length:200},(_,i)=>({id:crypto.randomUUID(),cells:{[existing.columns[0].id]:`元${i}`}}))
 assert.match(plan('項目名\na',{existing,mode:'append'}).errors.join(' '),/201.*200/)
})
test('invalid URL credentials, duplicate headers and excess ragged cells are not dropped',()=>{
 assert.match(plan('項目,URL\na,https://user:pass@example.com',{types:{1:'url'}}).errors.join(' '),/URL/)
 assert.match(plan('項目,同じ,同じ\na,b,c').errors.join(' '),/重複/)
 assert.match(plan('項目,本文\na,b,c').errors.join(' '),/列名/)
})

test('CSV and TSV round trips preserve all six confirmed column types and values',()=>{
 const columns=[{id:crypto.randomUUID(),name:'項目名',type:'text',role:'title'},...(['text','number','datetime','select','checkbox','url'] as const).map(type=>({id:crypto.randomUUID(),name:type,type,...(type==='select'?{options:['赤','青']}:{})}))]
 const contents=['日本語\n"引用"','=SUM(1)\t本文',-12,'2026-12-10T00:00:00.000Z','赤',false,'https://example.com/a?q=b']
 const data=parseSheetData({version:1,columns,rows:[{id:crypto.randomUUID(),cells:Object.fromEntries(columns.map((c,i)=>[c.id,contents[i]]))}]})
 for(const output of [sheetCsv(data),sheetTsv(data)]){
  const p=plan(output,{types:Object.fromEntries(data.columns.map((c,i)=>[i,c.type]))});assert.deepEqual(p.errors,[]);assert.deepEqual(p.data!.columns.map(c=>[c.name,c.type]),data.columns.map(c=>[c.name,c.type]));assert.deepEqual(p.data!.rows.map(r=>p.data!.columns.map(c=>r.cells[c.id])),[contents])
 }
})
test('unrepresentable NUL text and oversized input fail before conversion',()=>{
 assert.match(plan('項目\na\u0000b').errors.join(' '),/UTF-8/);assert.match(plan('x'.repeat(4*1024*1024+1)).errors.join(' '),/4MiB/)
})

test('scientific product codes and lossy decimals infer text and preserve their exact contents',()=>{
 const text='項目,コード,高精度\nA,1E3,0.12345678901234567890\nB,2E4,1.0000000000000001'
 const p=plan(text);assert.deepEqual(p.errors,[]);assert.deepEqual(p.columns.map(c=>c.type),['text','text','text']);assert.match(p.warnings.join(' '),/文字列/)
 assert.deepEqual(values(text),[['A','1E3','0.12345678901234567890'],['B','2E4','1.0000000000000001']])
 assert.deepEqual(values('項目,コード\nA,1E3\nB,1E3'),[['A','1E3'],['B','1E3']]);assert.equal(plan('項目,コード\nA,1E3\nB,1E3').columns[1].type,'text')
})
test('explicit numeric conversion accepts exact scientific values and rejects rounding or underflow',()=>{
 assert.deepEqual(values('項目,数\nA,1E3\nB,2E4',{types:{1:'number'}}),[['A',1000],['B',20000]])
 for(const value of ['0.12345678901234567890','1.0000000000000001','1e-999','0.12345678901234567']){
  const p=plan('項目,数\nA,'+value,{types:{1:'number'}});assert.equal(p.data,null);assert.match(p.errors.join(' '),/精度.*文字列/)
 }
 for(const value of ['0.1','1.2300','-0.5','0.00001','9007199254740991'])assert.deepEqual(values('項目,数\nA,'+value),[['A',Number(value)]])
})
test('sparse default status columns restore all choices and role without duplicate values',()=>{
 for(const source of ['項目,ステータス\nA,未着手','項目,ステータス\nA,未着手\nB,完了','項目,ステータス\nA,']){
  const p=plan(source);assert.deepEqual(p.errors,[]);assert.equal(p.columns[1].type,'select');assert.equal(p.data!.columns[1].role,'status');assert.deepEqual(p.data!.columns[1].options,['未着手','進行中','完了'])
 }
 const p=plan('項目,ステータス\nA,未着手',{types:{1:'text'}});assert.equal(p.data!.columns[1].type,'text');assert.equal(p.data!.columns[1].role,undefined)
 const custom=plan('項目,ステータス\nA,保留',{types:{1:'select'}});assert.equal(custom.data!.columns[1].role,undefined);assert.deepEqual(custom.data!.columns[1].options,['保留'])
})
test('CSV round trips a sparse status column without requiring a type override',()=>{
 const data=createSheetTemplate('custom');data.columns=data.columns.slice(0,2);data.rows=['未着手','完了'].map((status,i)=>({id:crypto.randomUUID(),cells:{[data.columns[0].id]:`項目${i}`,[data.columns[1].id]:status}}))
 const p=plan(sheetCsv(data));assert.deepEqual(p.errors,[]);assert.deepEqual(p.data!.columns.map(c=>[c.name,c.type,c.role,c.options]),data.columns.map(c=>[c.name,c.type,c.role,c.options]))
})
test('append keeps existing number columns unchanged and blocks precision loss',()=>{
 const data=createSheetTemplate('custom');data.columns.push({id:crypto.randomUUID(),name:'数',type:'number'});const before=structuredClone(data)
 const p=plan('項目名,数\nA,0.12345678901234567890',{existing:data,mode:'append'});assert.equal(p.data,null);assert.match(p.errors.join(' '),/精度.*取り込まない/);assert.deepEqual(data,before)
 const valid=plan('項目名,数\nA,1E3',{existing:data,mode:'append'});assert.deepEqual(valid.errors,[]);assert.deepEqual(valid.data!.columns,data.columns);assert.equal(valid.data!.rows[0].cells[data.columns[3].id],1000)
})

test('an oversized numeric-looking cell fails validation without blocking the parser',()=>{
 const moduleUrl=new URL('./sheet-import.ts',import.meta.url).href
 const script=`import {prepareSheetImport} from ${JSON.stringify(moduleUrl)};const p=prepareSheetImport('項目,数\\nA,'+'9'.repeat(100000)+'x');if(p.data||!p.errors.some(e=>e.includes('4096')))process.exitCode=1;`
 const result=spawnSync(process.execPath,['--experimental-strip-types','--input-type=module','-e',script],{timeout:3000,encoding:'utf8'})
 assert.equal(result.error,undefined,'oversized cells must finish validation within the subprocess deadline')
 assert.equal(result.status,0,result.stderr)
})
