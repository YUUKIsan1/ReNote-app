'use client'
import { ActionLabel } from "@/components/common/ActionFeedback"
import {useEffect,useMemo,useRef,useState} from 'react'
import {TaskDetailDialog} from '@/components/tasks/TaskDetailDialog'
import {readFreshBrowserSessionUserId} from '@/lib/api/client'
import {createSupabaseBrowserClient} from '@/lib/supabase/client'
import {useIsOffline} from '@/lib/pwa/online-status'
import {decodeSheetFile,prepareSheetImport,SHEET_IMPORT_BYTES,type SheetImportOptions} from '@/lib/documents/sheet-import'
import {ownedSheetCsv,downloadSheetCsv} from '@/lib/documents/sheet-export'
import {SHEET_LIMITS,SHEET_COLUMN_TYPES,type SheetColumnType,type SheetData} from '../../../../shared/document-sheet.ts'
import {SHEET_BUTTON,SHEET_FIELD,SHEET_PRIMARY_BUTTON} from './sheet-controls'
const TYPE_LABELS:Record<SheetColumnType,string>={text:'文字列',number:'数値',datetime:'日時',select:'選択肢',checkbox:'チェック',url:'URL'}

export function SheetImportDialog({owner,existing,documentId,onApply,onClose}:{owner:string;existing?:SheetData;documentId?:string;onApply:(data:SheetData)=>void;onClose:()=>void}) {
 const offline=useIsOffline(),alive=useRef(true),invalid=useRef(false),generation=useRef(0),busy=useRef(false)
 const [accountChanged,setAccountChanged]=useState(false)
 const [source,setSource]=useState(''),[encoding,setEncoding]=useState(''),[options,setOptions]=useState<SheetImportOptions>({mode:existing?'append':'replace'}),[reading,setReading]=useState(false),[checking,setChecking]=useState(false),[error,setError]=useState<string|null>(null),[replaceConfirm,setReplaceConfirm]=useState(false)
 const plan=useMemo(()=>prepareSheetImport(source,{...options,existing}),[source,options,existing])
 const append=Boolean(existing)&&options.mode!=='replace',maxRows=Math.max(0,SHEET_LIMITS.rows-(append?existing!.rows.length:0))
 useEffect(()=>{
  alive.current=true;generation.current++
  const {data}=createSupabaseBrowserClient().auth.onAuthStateChange((_event,session)=>{if(session?.user.id!==owner){invalid.current=true;setAccountChanged(true);generation.current++;setSource('');setEncoding('');setReading(false);setReplaceConfirm(false);setError('ログイン状態が変わりました。閉じてから開き直してください。')}})
  return()=>{alive.current=false;data.subscription.unsubscribe()}
 },[owner])
 function update(patch:Partial<SheetImportOptions>){setOptions(old=>({...old,...patch}));setReplaceConfirm(false);setError(null)}
 async function fileChanged(file:File|undefined){
  const current=++generation.current
  if(!file){setReading(false);return}
  setError(null);setReading(true);setReplaceConfirm(false)
  try{
   if(!/\.(csv|tsv)$/i.test(file.name))throw Error('CSVまたはTSVファイルを選んでください。')
   if(file.size>SHEET_IMPORT_BYTES)throw Error('ファイルは4MiB以内にしてください。必要な範囲だけ保存し直してください。')
   const decoded=decodeSheetFile(new Uint8Array(await file.arrayBuffer()))
   if(!alive.current||current!==generation.current||invalid.current)return
   setSource(decoded.text);setEncoding(decoded.encoding);setOptions(old=>({mode:old.mode}))
  }catch(cause){if(alive.current&&current===generation.current){setSource('');setEncoding('');setError(cause instanceof Error?cause.message:'ファイルを読めませんでした。UTF-8で保存し直してください。')}}
  finally{if(alive.current&&current===generation.current)setReading(false)}
 }
 async function apply(){
  if(!plan.data||offline||invalid.current||busy.current||reading)return
  if(existing&&!append&&!replaceConfirm){setReplaceConfirm(true);return}
  busy.current=true;setChecking(true);setError(null)
  try{
   if(await readFreshBrowserSessionUserId()!==owner)throw Error('owner_changed')
   if(!alive.current||invalid.current||!navigator.onLine)return
   onApply(plan.data)
  }catch{if(alive.current)setError('ログイン状態を確認できません。閉じてからログインし直してください。')}
  finally{busy.current=false;if(alive.current)setChecking(false)}
 }
 async function backup(){
  if(!existing||!documentId||offline||busy.current||invalid.current)return
  busy.current=true;setChecking(true);setError(null)
  try{const csv=await ownedSheetCsv(owner,documentId,existing);if(alive.current&&!invalid.current&&navigator.onLine)downloadSheetCsv(csv)}
  catch{if(alive.current)setError('CSVを書き出せませんでした。接続とログイン状態を確認してください。')}
  finally{busy.current=false;if(alive.current)setChecking(false)}
 }
 return <TaskDetailDialog presentation="modal" size="wide" title="CSV・スプシから取り込む" onClose={()=>{if(!checking)onClose()}}>
  <div className="min-w-0 space-y-5">
   <p className="text-sm leading-6 text-text-secondary">対応形式は .csv / .tsv（UTF-8・BOM 付き UTF-8・Shift_JIS）です。Google スプレッドシートや Excel は範囲をコピーして貼り付けられます。.xlsx は CSV で保存してから取り込んでください。確定するまで保存しません。</p>
   {offline&&<p role="status" className="text-sm text-text-secondary">オンラインに戻ってから取り込んでください。</p>}
   {error&&<p role="alert" className="break-words text-sm text-status-failed">{error}</p>}
   <fieldset disabled={offline||checking||accountChanged} className="min-w-0 space-y-4">
    {existing&&<label className="block text-sm text-text-primary">取り込み方<select className={`${SHEET_FIELD} mt-2`} value={options.mode} onChange={e=>update({mode:e.target.value as 'append'|'replace',mapping:undefined,limitRows:undefined})}><option value="append">追記する（列名で対応）</option><option value="replace">置き換える</option></select></label>}
    <label className="block text-sm text-text-primary">CSV / TSVファイル<span className={`${SHEET_BUTTON} relative mt-2 w-full focus-within:ring-2 focus-within:ring-brand/40`}>ファイルを選ぶ<input type="file" accept=".csv,.tsv,text/csv,text/tab-separated-values" aria-label="CSV / TSVファイル" className="absolute inset-0 h-full w-full cursor-pointer opacity-0" onChange={e=>{void fileChanged(e.target.files?.[0]);e.target.value=''}}/></span></label>
    {reading&&<p role="status" className="text-sm text-text-secondary">ファイルを読み込んでいます…</p>}
    {encoding&&<p className="text-xs text-text-muted">読み込んだ文字コード：{encoding}</p>}
    <label className="block text-sm text-text-primary">表を貼り付ける<textarea className={`${SHEET_FIELD} mt-2 min-h-36 font-mono`} spellCheck={false} value={source} onChange={e=>{generation.current++;setReading(false);setEncoding('');setSource(e.target.value);setOptions(old=>({mode:old.mode}));setReplaceConfirm(false);setError(null)}} placeholder={'項目名\t内容\n企画A\tメモ'}/></label>
    <div className="grid gap-3 sm:grid-cols-2"><label className="block text-sm text-text-primary">区切り文字<select className={`${SHEET_FIELD} mt-2`} value={options.delimiter??'auto'} onChange={e=>update({delimiter:e.target.value as SheetImportOptions['delimiter'],types:undefined,names:undefined,mapping:undefined,excludedColumns:undefined})}><option value="auto">自動（{plan.delimiter==='\t'?'タブ':'カンマ'}）</option><option value=",">カンマ（CSV）</option><option value={'\t'}>タブ（TSV）</option></select></label><label className="flex min-h-11 items-center gap-3 text-sm text-text-primary"><input type="checkbox" checked={options.header!==false} onChange={e=>update({header:e.target.checked,names:undefined,mapping:undefined})}/>1行目を見出しにする</label></div>
    <details className="rounded-lg border border-border-default p-3"><summary className="flex min-h-11 cursor-pointer items-center text-sm font-medium text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40">空の項目名・数式保護の扱い</summary><div className="space-y-2 pt-2"><label className="flex min-h-11 items-center gap-3 text-sm text-text-secondary"><input type="checkbox" checked={options.emptyTitle==='skip'} onChange={e=>update({emptyTitle:e.target.checked?'skip':'fill'})}/>項目名が空の行を除外する（通常は「（無題）」で補完）</label><label className="flex min-h-11 items-center gap-3 text-sm text-text-secondary"><input type="checkbox" checked={options.restoreFormula!==false} onChange={e=>update({restoreFormula:e.target.checked})}/>書き出しで付いた数式保護の &apos; を1文字戻す</label><p className="text-xs leading-5 text-text-muted">数式は実行しません。元から &apos; を含む値はチェックを外して保持できます。日時は端末の時刻として読み、UTCで保存します（末尾Zの日時はUTCのまま）。</p></div></details>
    {source&&<section aria-label="取り込みプレビュー" className="min-w-0 space-y-3">
     <div><h3 className="font-semibold text-text-primary">取り込みプレビュー</h3><p role="status" className="mt-1 text-sm text-text-secondary">{plan.columns.filter(c=>c.included&&(!append||c.target!==null)).length}列・{Math.max(0,plan.rowCount-plan.excludedRows)}行を取り込みます。空行{plan.blankRows}行を除外。先頭5行を表示。</p></div>
     <p className="text-xs leading-5 text-text-muted">{append?'既存の列型は変えません。合わない値は入力を直すか、その列を「取り込まない」にしてください。':'CSV / TSVには列型の情報がありません。通常の数字は数値になります。商品コードなどは「列名・型・取り込む列を変更する」で「文字列」を選んでください。先頭列は項目名（文字列）です。'}</p>
     {plan.rowCount>maxRows&&<label className="flex min-h-11 items-center gap-3 text-sm text-text-primary"><input type="checkbox" disabled={maxRows===0} checked={options.limitRows!==undefined} onChange={e=>update({limitRows:e.target.checked?maxRows:undefined})}/>先頭{maxRows}行だけ取り込む（残りを除外）</label>}
     <div className="min-w-0 overflow-x-auto rounded-lg border border-border-default" role="region" aria-label="先頭5行の表" tabIndex={0}><table className="w-full text-left text-sm"><thead><tr>{plan.columns.filter(c=>c.included).map(c=><th scope="col" key={c.index} className="min-w-32 border-b border-border-default p-3 text-text-secondary">{c.name||'列名未設定'}<span className="mt-1 block text-xs font-normal">{append?(c.target===null?'取込対象外':existing!.columns.find(col=>col.id===c.target)?.name??'対応先未選択'):TYPE_LABELS[c.type]}</span></th>)}</tr></thead><tbody>{plan.preview.map((row,i)=><tr key={i}>{row.map((cell,j)=><td key={j} className="max-w-64 whitespace-pre-wrap break-words border-b border-border-default p-3 align-top text-text-primary">{cell.length>160?cell.slice(0,160)+'…（プレビューのみ省略）':cell}</td>)}</tr>)}</tbody></table></div>
     <details className="rounded-lg border border-border-default p-3"><summary className="flex min-h-11 cursor-pointer items-center text-sm font-medium text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40">{append?'列の対応を確認・変更する':'列名・型・取り込む列を変更する'}</summary><div className="space-y-3 pt-3">{plan.columns.map(c=><fieldset key={c.index} className="min-w-0 space-y-2 rounded-lg border border-border-default bg-card p-3"><legend className="px-1 text-xs text-text-muted">{c.index+1}列目</legend>
      {!append&&<label className="flex min-h-11 items-center gap-3 text-sm text-text-primary"><input type="checkbox" aria-label={`${c.index+1}列目を取り込む`} checked={c.included} disabled={c.index===0} onChange={e=>update({excludedColumns:e.target.checked?(options.excludedColumns??[]).filter(i=>i!==c.index):[...(options.excludedColumns??[]),c.index]})}/>この列を取り込む</label>}
      <label className="block text-sm text-text-primary">列名<input className={`${SHEET_FIELD} mt-1`} aria-label={`${c.index+1}列目の列名`} readOnly={append} value={c.name} disabled={!c.included} onChange={e=>update({names:{...options.names,[c.index]:e.target.value}})}/></label>
      {append?<label className="block text-sm text-text-primary">対応する列<select className={`${SHEET_FIELD} mt-1`} aria-label={`${c.index+1}列目の対応先`} value={c.target===null?'skip':c.target??''} onChange={e=>update({mapping:{...options.mapping,[c.index]:e.target.value==='skip'?null:e.target.value}})}><option value="">対応先を選択</option><option value="skip">取り込まない</option>{existing!.columns.map(col=><option key={col.id} value={col.id}>{col.name}（{TYPE_LABELS[col.type]}）</option>)}</select></label>:<label className="block text-sm text-text-primary">列の型<select className={`${SHEET_FIELD} mt-1`} aria-label={`${c.index+1}列目の型`} value={c.type} disabled={c.index===0||!c.included} onChange={e=>update({types:{...options.types,[c.index]:e.target.value as SheetColumnType}})}>{SHEET_COLUMN_TYPES.map(type=><option key={type} value={type}>{TYPE_LABELS[type]}</option>)}</select></label>}
     </fieldset>)}</div></details>
     {plan.warnings.map((warning,i)=><p key={i} className="text-sm leading-6 text-text-secondary">{warning}</p>)}
     {plan.errors.length>0&&<div role="alert" className="space-y-2 rounded-lg border border-status-failed/30 bg-status-failed/10 p-3"><p className="text-sm font-semibold text-text-primary">取り込む前に確認してください</p>{plan.errors.map((message,i)=><p key={i} className="break-words text-sm leading-6 text-text-primary">{message}</p>)}</div>}
    </section>}
   </fieldset>
   {replaceConfirm&&existing&&plan.data&&<section role="alert" className="space-y-3 rounded-lg border border-status-pending/40 bg-card p-4"><h3 className="font-semibold text-text-primary">今の内容を置き換えますか？</h3><p className="text-sm leading-6 text-text-secondary">{existing.columns.length}列・{existing.rows.length}行 → {plan.data.columns.length}列・{plan.data.rows.length}行。版履歴からは戻せません。必要なら先にCSVの控えを保存してください。</p><button className={SHEET_BUTTON} type="button" disabled={offline||checking} onClick={()=>void backup()}>今の内容をCSVで書き出す</button><button className={`${SHEET_BUTTON} ml-2`} type="button" disabled={checking} onClick={()=>setReplaceConfirm(false)}>置き換えをやめる</button></section>}
   <div className="grid grid-cols-1 gap-3 sm:grid-cols-2"><button type="button" className={SHEET_BUTTON} disabled={checking} onClick={onClose}>キャンセル</button><button aria-busy={checking} type="button" className={SHEET_PRIMARY_BUTTON} disabled={!plan.data||offline||checking||reading||accountChanged} onClick={()=>void apply()}><ActionLabel busy={checking} pendingText="確認中…">{replaceConfirm?'置き換えて保存する':existing?(append?'追記して保存する':'置き換えを確認する'):'この内容を使う'}</ActionLabel></button></div>
   <p className="text-xs leading-5 text-text-muted">{existing?'確定後は自動保存します。保存できなかった場合も手元の内容を残します。':'この画面では保存しません。シート名を入力し「スプシを作成する」で保存します。'}</p>
  </div>
 </TaskDetailDialog>
}
