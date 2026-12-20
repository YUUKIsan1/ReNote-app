import {parseSheetData,SHEET_LIMITS,SHEET_STATUSES,type SheetCell,type SheetColumn,type SheetColumnType,type SheetData} from '../../../../shared/document-sheet.ts'

export const SHEET_IMPORT_BYTES=4*1024*1024
export type SheetDelimiter=','|'\t'
export type SheetImportOptions={delimiter?:SheetDelimiter|'auto';header?:boolean;emptyTitle?:'fill'|'skip';restoreFormula?:boolean;types?:Record<number,SheetColumnType>;names?:Record<number,string>;mapping?:Record<number,string|null>;excludedColumns?:number[];limitRows?:number;existing?:SheetData;mode?:'append'|'replace'}
export type ImportColumn={index:number;name:string;type:SheetColumnType;included:boolean;target:string|null|undefined}
export type SheetImportPlan={data:SheetData|null;columns:ImportColumn[];preview:string[][];errors:string[];warnings:string[];delimiter:SheetDelimiter;rowCount:number;blankRows:number;emptyTitles:number;excludedRows:number;restoredFormulas:number}
const formula=/^[\s\u0000-\u001f]*[=+@-]/
const bytes=(s:string)=>new TextEncoder().encode(s).length

export function decodeSheetFile(raw:Uint8Array):{text:string;encoding:string} {
 if(raw.byteLength>SHEET_IMPORT_BYTES)throw Error('ファイルは4MiB以内にしてください。必要な範囲だけCSV / TSVで保存し直してください。')
 try{return {text:new TextDecoder('utf-8',{fatal:true}).decode(raw),encoding:'UTF-8'}}catch{}
 try{return {text:new TextDecoder('shift_jis',{fatal:true}).decode(raw),encoding:'Shift_JIS'}}catch{throw Error('文字コードを読み取れません。UTF-8で保存し直してください。')}
}
/** No evaluation, HTML parsing or network access. Quoted newlines are one record. */
export function parseDelimited(source:string,delimiter:SheetDelimiter):string[][] {
 if(bytes(source)>SHEET_IMPORT_BYTES)throw Error('入力は4MiB以内にしてください。必要な範囲だけ貼り付けてください。')
 if(source.includes('\u0000'))throw Error('NUL文字は取り込めません。UTF-8のCSV / TSVで保存し直してください。')
 const text=source.replace(/^\uFEFF/,''),rows:string[][]=[]
 let row:string[]=[],cell='',state:'plain'|'quoted'|'closed'='plain',started=false
 const field=()=>{row.push(cell);cell='';state='plain';if(row.length>100)throw Error('1行の列数が多すぎます。20列以内の範囲を選び直してください。')}
 const record=()=>{field();rows.push(row);row=[];started=false;if(rows.length>10000)throw Error('行数が多すぎます。200行以内の範囲を選び直してください。')}
 for(let i=0;i<text.length;i++){
  const c=text[i]
  if(state==='quoted'){
   started=true
   if(c==='"'){if(text[i+1]==='"'){cell+='"';i++}else state='closed'}else cell+=c
  }else if(c===delimiter){field();started=true}
  else if(c==='\r'||c==='\n'){record();if(c==='\r'&&text[i+1]==='\n')i++}
  else if(c==='"'&&state==='plain'&&cell===''){state='quoted';started=true}
  else if(state==='closed'||c==='"')throw Error(`${rows.length+1}行目の引用符を確認してください。引用符の中の " は "" にしてください。`)
  else{cell+=c;started=true}
 }
 if(state==='quoted')throw Error(`${rows.length+1}行目の引用符が閉じられていません。`)
 if(started||row.length||cell)record()
 return rows
}
export function detectDelimiter(text:string):SheetDelimiter {
 // Count separators outside quotes in the first logical record, tolerating unfinished input.
 let quoted=false,commas=0,tabs=0
 for(let i=0;i<text.length;i++){
  const c=text[i]
  if(c==='"'){if(quoted&&text[i+1]==='"')i++;else quoted=!quoted}
  else if(!quoted){if(c==='\n'||c==='\r')break;if(c===',')commas++;if(c==='\t')tabs++}
 }
 return tabs>commas?'\t':','
}
export function importLocalDate(raw:string):string|null {
 const text=raw.trim()
 if(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(text)){
  const date=new Date(text);return Number.isFinite(date.getTime())&&date.toISOString().slice(0,19)===text.slice(0,19)?date.toISOString():null
 }
 const m=text.match(/^(\d{4})([-/])(\d{1,2})\2(\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/)
 if(!m)return null
 const [y,mo,d,h,mi,s]=[Number(m[1]),Number(m[3]),Number(m[4]),Number(m[5]??0),Number(m[6]??0),Number(m[7]??0)]
 const date=new Date(0);date.setFullYear(y,mo-1,d);date.setHours(h,mi,s,0)
 return date.getFullYear()===y&&date.getMonth()===mo-1&&date.getDate()===d&&date.getHours()===h&&date.getMinutes()===mi&&date.getSeconds()===s?date.toISOString():null
}
const numericSyntax=/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i
const numeric=(s:string)=>numericSyntax.test(s.trim())&&Number.isFinite(Number(s))
/** Compare decimal values without rounding them or expanding a user-supplied exponent. */
function decimalKey(text:string):string {
 const [coefficient,exponent='0']=text.trim().toLowerCase().split('e')
 const digits=coefficient.replace(/^[+-]/,'').replace('.','').replace(/^0+/,'')
 if(!digits)return '0'
 const significant=digits.replace(/0+$/,'')
 const scale=Number(exponent)-(coefficient.split('.')[1]?.length??0)+digits.length-significant.length
 return `${coefficient.startsWith('-')?'-':''}${significant}e${scale}`
}
const losslessNumber=(s:string)=>numeric(s)&&decimalKey(s)===decimalKey(String(Number(s)))
const numericText=(s:string)=>numericSyntax.test(s.trim())&&(/[eE]/.test(s)||/^[-+]?0\d/.test(s.trim())||!losslessNumber(s)||(Number.isInteger(Number(s))&&!Number.isSafeInteger(Number(s))))
const validUrl=(s:string)=>{try{const u=new URL(s);return /^https?:$/.test(u.protocol)&&Boolean(u.hostname)&&!u.username&&!u.password&&s.length<=2048}catch{return false}}
function infer(values:string[],name:string):SheetColumnType {
 if(name==='ステータス'&&values.every(s=>s===''||(SHEET_STATUSES as readonly string[]).includes(s)))return 'select'
 const v=values.filter(s=>s!=='');if(!v.length)return 'text'
 if(v.every(s=>/^(true|false)$/i.test(s.trim())))return 'checkbox'
 if(v.some(numericText))return 'text'
 if(v.every(numeric))return 'number'
 if(v.every(s=>importLocalDate(s)!==null))return 'datetime'
 if(v.every(validUrl))return 'url'
 const unique=new Set(v)
 return unique.size<=SHEET_LIMITS.options&&unique.size<v.length&&v.every(s=>s===s.trim()&&s.length<=SHEET_LIMITS.name)?'select':'text'
}
function convert(text:string,column:SheetColumn,append:boolean):SheetCell {
 if(text==='')return null
 if(text.length>SHEET_LIMITS.text)throw Error('セルは4096文字以内にしてください。')
 if(column.type==='number'){if(!numeric(text))throw Error('数値として読めません。');const n=Number(text);if(Number.isInteger(n)&&!Number.isSafeInteger(n))throw Error('正確に保持できる数値の範囲を超えています。文字列を選んでください。');if(!losslessNumber(text))throw Error(`数値にすると精度が失われます。${append?'入力を直すか、この列を「取り込まない」にしてください。':'文字列を選ぶか、入力を直してください。'}`);return n}
 if(column.type==='checkbox'){if(!/^(true|false)$/i.test(text.trim()))throw Error('チェックはTRUE / FALSEにしてください。');return text.trim().toLowerCase()==='true'}
 if(column.type==='datetime'){const date=importLocalDate(text);if(!date)throw Error('日時として読めません。年月日と時刻を確認してください。');return date}
 if(column.type==='url'&&!validUrl(text))throw Error('URLは認証情報を含まないhttp(s)の完全なURLにしてください。')
 if(column.type==='select'&&!column.options?.includes(text))throw Error('登録された選択肢にない値です。')
 return text
}
/** A complete, validated replacement draft or explicit errors. Nothing is silently truncated. */
export function prepareSheetImport(source:string,options:SheetImportOptions={}):SheetImportPlan {
 const delimiter=options.delimiter&&options.delimiter!=='auto'?options.delimiter:detectDelimiter(source)
 const result:SheetImportPlan={data:null,columns:[],preview:[],errors:[],warnings:[],delimiter,rowCount:0,blankRows:0,emptyTitles:0,excludedRows:0,restoredFormulas:0}
 const errors=result.errors,append=options.mode==='append'&&Boolean(options.existing),existing=options.existing
 let records:string[][]
 try{records=parseDelimited(source,delimiter)}catch(e){errors.push((e as Error).message);return result}
 const indexed=records.map((cells,index)=>({cells,line:index+1})).filter(r=>{if(r.cells.every(s=>s.trim()==='')){result.blankRows++;return false}return true})
 if(!indexed.length){errors.push('ファイルを選ぶか、表を貼り付けてください。');return result}
 const restore=(s:string)=>{if(options.restoreFormula!==false&&s.startsWith("'")&&formula.test(s.slice(1))){result.restoredFormulas++;return s.slice(1)}return s}
 const header=options.header!==false?indexed.shift()!.cells.map(restore):null
 const width=Math.max(header?.length??0,...indexed.map(r=>r.cells.length))
 const names=Array.from({length:width},(_,i)=>options.names?.[i]??(header?header[i]?.trim()??'':`列${i+1}`))
 const raw=indexed.map(r=>({...r,cells:Array.from({length:width},(_,i)=>restore(r.cells[i]??''))}))
 result.columns=names.map((name,index)=>{
  const matches=existing?.columns.filter(c=>c.name===name)??[]
  const target=options.mapping&&Object.hasOwn(options.mapping,index)?options.mapping[index]:matches.length===1?matches[0].id:undefined
  return {index,name,type:append?existing!.columns.find(c=>c.id===target)?.type??'text':index===0?'text':options.types?.[index]??infer(raw.map(r=>r.cells[index]),name),included:!options.excludedColumns?.includes(index),target}
 })
 for(const c of result.columns){
  if(append||c.index===0||c.type!=='text'||options.types?.[c.index])continue
  if(raw.some(r=>numericText(r.cells[c.index])))result.warnings.push(`「${c.name}」は数値の書式や精度を保つため、文字列として取り込みます。`)
  else if(raw.some(r=>/^(?:\d{4}[-/]\d|https?:|true$|false$)/i.test(r.cells[c.index])))result.warnings.push(`「${c.name}」には形式が混在する値があります。文字列として保持します。必要なら列の型を変更して確認してください。`)
 }
 const included=result.columns.filter(c=>c.included)
 if(!included.length||(!append&&!included.some(c=>c.index===0)))errors.push('先頭の項目名列は取り込んでください。')
 let columns:SheetColumn[]=[]
 if(append){
  columns=existing!.columns
  const mapped=new Set<string>()
  for(const c of included){
   if(c.target===undefined)errors.push(`「${c.name}」の対応先を選ぶか「取り込まない」を選んでください。`)
   else if(c.target!==null){if(!columns.some(col=>col.id===c.target))errors.push(`「${c.name}」の対応先が無効です。`);if(mapped.has(c.target))errors.push(`「${c.name}」の対応先が重複しています。`);mapped.add(c.target)}
  }
  if(!mapped.has(columns[0].id))errors.push('項目名列の対応先を選んでください。')
 }else{
  if(included.length>SHEET_LIMITS.columns)errors.push(`${included.length}列あります。上限20列です。取り込まない列のチェックを外してください。`)
  const seen=new Set<string>()
  columns=included.map(c=>{
   if(!c.name.trim()||c.name.length>SHEET_LIMITS.name)errors.push(`${c.index+1}列目の列名は1〜60文字にしてください。`)
   if(seen.has(c.name.trim()))errors.push(`列名「${c.name}」が重複しています。列名を変更してください。`);seen.add(c.name.trim())
   const col:SheetColumn={id:crypto.randomUUID(),name:c.name.trim(),type:c.type,...(c.index===0?{role:'title' as const}:{})}
   if(c.type==='select'){
    col.options=[...new Set(raw.map(r=>r.cells[c.index]).filter(s=>s!==''))]
    if(c.name==='ステータス'&&col.options.every(s=>(SHEET_STATUSES as readonly string[]).includes(s))){col.options=[...SHEET_STATUSES];col.role='status'}
    if(!col.options.length||col.options.length>30||col.options.some(s=>!s.trim()||s!==s.trim()||s.length>60))errors.push(`「${c.name}」の選択肢は1〜30個・各1〜60文字です。文字列を選ぶか入力を直してください。`)
   }
   if(c.name==='期日'&&c.type==='datetime')col.role='due'
   return col
  })
 }
 const titleSource=append?included.find(c=>c.target===columns[0].id)?.index:0
 let selected=raw.filter(r=>{const empty=!(r.cells[titleSource??0]??'').trim();if(empty)result.emptyTitles++;return !(empty&&options.emptyTitle==='skip')})
 result.rowCount=selected.length
 if(options.limitRows!==undefined){const limit=Math.max(0,Math.floor(options.limitRows));result.excludedRows=selected.length-Math.min(limit,selected.length);selected=selected.slice(0,limit)}
 if(result.emptyTitles)result.warnings.push(`項目名が空の${result.emptyTitles}行を${options.emptyTitle==='skip'?'除外します。':'「（無題）」で補完します。'}`)
 if(result.restoredFormulas)result.warnings.push(`数式保護のアポストロフィを${result.restoredFormulas}セルで1文字戻します。数式は実行しません。`)
 if(result.excludedRows)result.warnings.push(`選択により末尾の${result.excludedRows}行を取り込みません。`)
 const omitted=included.filter(c=>append&&c.target===null).length+result.columns.filter(c=>!c.included).length
 if(omitted)result.warnings.push(`選択により${omitted}列を取り込みません。`)
 const total=selected.length+(append?existing!.rows.length:0)
 if(total>SHEET_LIMITS.rows)errors.push(`${total}行になります。上限200行です。範囲を減らすか、末尾の行を除外してください。`)
 if(!selected.length)errors.push('取り込める行がありません。範囲と項目名を確認してください。')
 result.preview=selected.slice(0,5).map(r=>included.map(c=>r.cells[c.index]))
 // Invalid schemas cannot be converted safely; the preview above still shows the input.
 if(errors.length)return result
 const rows=selected.map(r=>{
  const cells:Record<string,SheetCell>=Object.fromEntries(columns.map(c=>[c.id,null]))
  for(let i=0;i<included.length;i++){
   const source=included[i],column=append?columns.find(c=>c.id===source.target):columns[i]
   if(!column)continue
   let value=r.cells[source.index]
   if(column.role==='title'&&!value.trim())value='（無題）'
   try{if(column.role==='title'&&value.length>200)throw Error('項目名は200文字以内にしてください。');cells[column.id]=convert(value,column,append)}catch(e){if(errors.length<20)errors.push(`${r.line}行目「${column.name}」: ${(e as Error).message}`)}
  }
  return {id:crypto.randomUUID(),cells}
 })
 if(errors.length)return result
 try{result.data=parseSheetData({version:1,columns,rows:[...(append?existing!.rows:[]),...rows]})}catch(e){errors.push(bytes(JSON.stringify({version:1,columns,rows:[...(append?existing!.rows:[]),...rows]}))>SHEET_LIMITS.bytes?'表全体が512KiBを超えています。取り込む行・列や本文を減らしてください。':(e as Error).message)}
 return result
}
