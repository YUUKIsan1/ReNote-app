'use client'
import { ActionLabel } from "@/components/common/ActionFeedback"
import {useEffect,useRef,useState} from 'react'
import {TaskDetailDialog} from '@/components/tasks/TaskDetailDialog'
import {useConfirmDialog} from '@/components/common/ConfirmDialogProvider'
import {applySheetColumns} from '@/lib/documents/sheet-columns'
import {sheetLinkKind,SHEET_COLUMN_TYPES,SHEET_LIMITS,type SheetData,type SheetColumn,type SheetColumnType} from '../../../../shared/document-sheet.ts'
import {SHEET_FIELD,SHEET_BUTTON} from './NewSheetClient'
export const COLUMN_TYPE_LABELS:Record<SheetColumnType,string>={text:'文字',number:'数値',datetime:'日時',select:'選択肢',checkbox:'チェック',url:'URL'}
type Choice = {id: string; original?: string; value: string}
type DraftColumn = Omit<SheetColumn,'options'> & {choices?: Choice[]}
const choice = (value: string, original?: string): Choice => ({id: crypto.randomUUID(), value, original})
export function SheetColumnsDialog({data,onApply,onClose}:{data:SheetData;onApply:(data:SheetData)=>void;onClose:()=>void}) {
 const [columns,setColumns]=useState<DraftColumn[]>(()=>data.columns.map(({options,...column})=>({...column,choices:options?.map(value=>choice(value,value))})))
 const [applying,setApplying]=useState(false),applyingRef=useRef(false),alive=useRef(true)
 useEffect(()=>{alive.current=true;return()=>{alive.current=false}},[])
 const [error,setError]=useState<string|null>(null),confirm=useConfirmDialog(),errorRef=useRef<HTMLParagraphElement>(null)
 useEffect(()=>{if(error){errorRef.current?.focus();errorRef.current?.scrollIntoView({block:'nearest'})}},[error])
 function change(id:string,patch:Partial<DraftColumn>){setColumns(old=>old.map(c=>c.id===id?{...c,...patch}:c));setError(null)}
 function changeType(column:DraftColumn,type:SheetColumnType) {
  const values=[...new Set(data.rows.map(row=>row.cells[column.id]).filter(value=>value!==null&&value!==undefined&&value!=='').map(String))]
  change(column.id,{type,...(type==='select'&&!column.choices?{choices:(values.length?values:['選択肢1']).map(value=>choice(value,value))}:{})})
 }
 async function remove(column:DraftColumn) {if(column.role==='title')return;if(await confirm({title:'列を削除しますか？',description:'この列に入っている値も削除されます。',confirmLabel:'削除する'}))setColumns(old=>old.filter(c=>c.id!==column.id))}
 function removeChoice(column:DraftColumn,item:Choice) {
  if(item.original!==undefined&&data.rows.some(row=>{const value=row.cells[column.id];return value!==null&&value!==undefined&&String(value)===item.original})){setError('使用中の選択肢は削除できません。先に表のセルを別の選択肢へ変更してください。');return}
  change(column.id,{choices:column.choices?.filter(value=>value.id!==item.id)})
 }
 async function apply() {
  if(applyingRef.current)return
  applyingRef.current=true;setApplying(true)
  try {
   const proposed=columns.map(({choices,...column})=>({...column,...(column.type==='select'?{options:choices?.map(item=>item.value)}:{})}))
   const renames=Object.fromEntries(columns.map(column=>[column.id,Object.fromEntries((column.choices??[]).filter(item=>item.original!==undefined).map(item=>[item.original!,item.value.trim()]))]))
   const next=applySheetColumns(data,proposed,renames)
   const detached=data.columns.filter(column=>(column.role==='status'||column.role==='due')&&next.columns.some(value=>value.id===column.id&&value.role!==column.role))
   if(detached.length){
    const features=[...(detached.some(column=>column.role==='status')?['件数サマリ・完了の取り消し線・新規行の「未着手」初期値']:[]),...(detached.some(column=>column.role==='due')?['期日の強調表示']:[])]
    if(!await confirm({title:'通常の列に変更しますか？',description:`${detached.map(column=>column.role==='status'?'ステータス列':'期日列').join('・')}を通常の列にすると、${features.join('、')}が使えなくなります。この画面から役割を元に戻せません。セルの値は残します。`,confirmLabel:'通常の列に変更'}))return
   }
   if(alive.current)onApply(next)
  }catch(cause){if(alive.current)setError(cause instanceof Error?cause.message:'列の設定を確認してください。')}
  finally{applyingRef.current=false;if(alive.current)setApplying(false)}
 }
 return <TaskDetailDialog presentation="modal" size="compact" title="列を編集" onClose={()=>{if(!applyingRef.current)onClose()}}><div className="space-y-4">
  <p className="text-sm leading-6 text-text-secondary">先頭の項目名は文字型、関連付け列はURL型です。それ以外の列は値があっても型を変更できます。変換できない値がある場合は保存せず、元の内容を残します。</p>
  <p className="text-xs leading-5 text-text-secondary">ステータス・期日を通常列に変えると、件数サマリ・完了の取り消し線・新規行の初期値や期日の強調表示が使えなくなります。この画面から役割を元に戻せません。</p>
  {error&&<p ref={errorRef} role="alert" tabIndex={-1} className="text-sm text-status-failed outline-none">{error}</p>}
  {columns.map((column,index)=><fieldset key={column.id} disabled={applying} className="space-y-3 rounded-lg border border-border-default p-3">
   <legend className="px-1 text-xs text-text-muted">{index+1}列目{column.role==='title'?' · 項目名':''}</legend>
   <label className="block text-sm text-text-secondary">列名<input className={`${SHEET_FIELD} mt-2`} value={column.name} maxLength={60} onChange={e=>change(column.id,{name:e.target.value})}/></label>
   <label className="block text-sm text-text-secondary">型<select className={`${SHEET_FIELD} mt-2`} disabled={column.role==='title'||Boolean(sheetLinkKind(column))} value={column.type} onChange={e=>changeType(column,e.target.value as SheetColumnType)}>{SHEET_COLUMN_TYPES.map(type=><option key={type} value={type}>{COLUMN_TYPE_LABELS[type]}</option>)}</select></label>
   {column.type==='select'&&<div className="space-y-2"><p className="text-sm text-text-secondary">選択肢</p><p className="text-xs leading-5 text-text-muted">名前を変えると、その選択肢を使うセルも更新します。</p>
    {column.choices?.map((item,i)=><div key={item.id} className="flex items-center gap-2"><input aria-label={`選択肢${i+1}`} className={`${SHEET_FIELD} flex-1`} value={item.value} maxLength={60} onChange={e=>change(column.id,{choices:column.choices?.map(current=>current.id===item.id?{...current,value:e.target.value}:current)})}/><button className="action-danger shrink-0 action-compact" aria-label={`選択肢${i+1}を削除`} type="button" onClick={()=>removeChoice(column,item)}>削除</button></div>)}
    <button className={SHEET_BUTTON} disabled={(column.choices?.length??0)>=SHEET_LIMITS.options} type="button" onClick={()=>change(column.id,{choices:[...(column.choices??[]),choice('新しい選択肢')]})}>＋ 選択肢を追加</button>
   </div>}
   {column.role!=='title'&&<button className="action-danger" type="button" onClick={()=>void remove(column)}>この列を削除</button>}
  </fieldset>)}
  <button className={`${SHEET_BUTTON} w-full`} type="button" disabled={applying||columns.length>=SHEET_LIMITS.columns} onClick={()=>setColumns(old=>[...old,{id:crypto.randomUUID(),name:'新しい列',type:'text'}])}>＋ 列を追加</button>
  <div className="flex gap-2"><button className={`${SHEET_BUTTON} flex-1`} type="button" disabled={applying} onClick={onClose}>キャンセル</button><button aria-busy={applying} className="action-primary flex-1" type="button" disabled={applying} onClick={()=>void apply()}><ActionLabel busy={applying} pendingText="保存中…">列を保存</ActionLabel></button></div>
 </div></TaskDetailDialog>
}
