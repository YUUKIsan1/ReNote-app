'use client'
import { isPostsEnabled } from "@/lib/launch-flags"
import { RetryLabel } from "@/components/common/ActionFeedback"
import {useCallback,useEffect,useState} from 'react'
import {TaskDetailDialog} from '@/components/tasks/TaskDetailDialog'
import {apiFetchForOwner} from '@/lib/api/client'
import {sheetLinkKind,withSheetRowLinks,type SheetData,type SheetRow} from '../../../../shared/document-sheet.ts'
import {sheetReferenceId} from '@/lib/documents/sheet-reference'
import {SHEET_BUTTON,SHEET_FIELD} from './NewSheetClient'
type Entry={id:string;title:string;can_link_from_sheet?:boolean;document_kind?:'knowledge'|'post'}
function hiddenPost(entry:Entry|undefined) {
 return entry?.document_kind==='post'&&!isPostsEnabled()
}
type Index={documents:Entry[];tasks:Entry[];loading:boolean;error:boolean}
export function useSheetLinkIndex(owner:string,projectId:string|undefined,enabled:boolean) {
 const [index,setIndex]=useState<Index>({documents:[],tasks:[],loading:true,error:false}),[attempt,setAttempt]=useState(0)
 useEffect(()=>{
  if(!enabled||!projectId)return
  let alive=true
  async function pages(kind:'documents'|'tasks') {
   const entries:Entry[]=[],seen=new Set<string>();let cursor:string|undefined;let count=0
   do {
    const query=new URLSearchParams({limit:'100',...(kind==='documents'?{project_id:projectId!}:{}),...(cursor?{cursor}:{})})
    const result=await apiFetchForOwner<{documents?:Entry[];tasks?:Entry[];next_cursor?:string|null}>(kind==='documents'?`/api/v1/documents?${query}`:`/api/v1/projects/${encodeURIComponent(projectId!)}/tasks?${query}`,owner,{cache:'no-store'})
    if(!alive)return []
    const page=result[kind];if(!Array.isArray(page))throw Error('invalid index')
    count+=page.length;if(count>10000)throw Error('incomplete index')
    entries.push(...(kind==='tasks'?page.filter(entry=>entry.can_link_from_sheet===true):page));cursor=result.next_cursor??undefined
    if(cursor&&(seen.has(cursor)||entries.length>10000))throw Error('incomplete index')
    if(cursor)seen.add(cursor)
   }while(cursor)
   return entries
  }
  void Promise.all([pages('documents'),pages('tasks')]).then(([documents,tasks])=>{if(alive)setIndex({documents,tasks,loading:false,error:false})}).catch(()=>{if(alive)setIndex({documents:[],tasks:[],loading:false,error:true})})
  return()=>{alive=false}
 },[owner,projectId,enabled,attempt])
 const reload=useCallback(()=>{setIndex({documents:[],tasks:[],loading:true,error:false});setAttempt(n=>n+1)},[])
 return {...index,reload}
}
function currentLinks(data:SheetData,row:SheetRow) {
 const values={document:null as string|null,task:null as string|null}
 for(const column of data.columns){const kind=sheetLinkKind(column);if(kind&&row.cells[column.id])values[kind]=String(row.cells[column.id])}
 return values
}
export function SheetRowLinkSummary({data,row,index,onOpen,disabled,canSelect=true}:{data:SheetData;row:SheetRow;index:Index;onOpen:()=>void;disabled:boolean;canSelect?:boolean}) {
 const values=currentLinks(data,row)
 return <div className="space-y-1 border-t border-border-default px-2 py-2">
  <button type="button" className="min-h-11 text-xs font-semibold text-brand underline disabled:opacity-50" disabled={disabled} onClick={onOpen}>{canSelect?'関連付け':'関連付けを解除'}</button>
  {(['document','task'] as const).map(kind=>{
   const value=values[kind];if(!value)return null
   const id=sheetReferenceId(value,kind),entry=(kind==='document'?index.documents:index.tasks).find(e=>e.id===id)
   return <p key={kind} className="break-words text-xs text-text-secondary">{kind==='document'?'ドキュメント':'タスク'}：{!canSelect?'プロジェクトが未設定です（解除してください）':index.loading?'確認中…':index.error?'確認できません':hiddenPost(entry)?'非表示のドキュメント':entry?<a className="inline-flex min-h-11 items-center text-brand underline" href={`/${kind==='document'?'documents':'tasks'}/${entry.id}`} target="_blank" rel="noopener noreferrer">{entry.title}</a>:'無効な関連付け（削除済み・移動済み）'}</p>
  })}
 </div>
}
export function SheetRowLinksDialog({data,row,index,onApply,onClose,canSelect=true}:{data:SheetData;row:SheetRow;index:ReturnType<typeof useSheetLinkIndex>;onApply:(next:SheetData)=>void;onClose:()=>void;canSelect?:boolean}) {
 const current=currentLinks(data,row),[documentId,setDocumentId]=useState(()=>sheetReferenceId(current.document,'document')??''),[taskId,setTaskId]=useState(()=>sheetReferenceId(current.task,'task')??''),[error,setError]=useState<string|null>(null)
 const fields=[{kind:'document',name:'ドキュメント',items:index.documents,value:documentId,set:setDocumentId},{kind:'task',name:'タスク',items:index.tasks,value:taskId,set:setTaskId}] as const
 const apply=(documentRef:string,taskRef:string)=>{try{onApply(withSheetRowLinks(data,row.id,documentRef,taskRef,window.location.origin));onClose()}catch{setError('関連付けを変更できませんでした。列数上限（20列）と他のセルの入力を確認してください。')}}
 const clear=()=>apply('','')
 if(!canSelect)return <TaskDetailDialog presentation="modal" size="compact" title="行の関連付け" onClose={onClose}><div className="space-y-4"><p className="text-sm leading-6 text-text-secondary">プロジェクトが未設定のため、新しい関連付けは選べません。残っている関連付けを解除して保存できます。</p>{error&&<p role="alert" className="text-sm text-status-failed">{error}</p>}<button className="action-danger w-full" type="button" onClick={clear}>この行の関連付けを解除する</button></div></TaskDetailDialog>
 return <TaskDetailDialog presentation="modal" size="compact" title="行の関連付け" onClose={onClose}><form className="space-y-4" onSubmit={e=>{e.preventDefault();apply(documentId,taskId)}}>
  <p className="text-sm leading-6 text-text-secondary">同じプロジェクトのドキュメントとタスクを1つずつ選びます。URL列として保存し、対象は変更しません。</p>
  {index.loading&&<p role="status" className="text-sm text-text-secondary">候補を確認しています…</p>}
  {index.error&&<div role="alert" className="space-y-2 text-sm text-text-secondary"><p>候補を取得できません。接続を確認して再取得してください。</p><button className={SHEET_BUTTON} type="button" onClick={index.reload}><RetryLabel /></button></div>}
  {fields.map(field=><label key={field.kind} className="block text-sm text-text-secondary">{field.name}<select aria-label={`関連${field.name}`} className={`${SHEET_FIELD} mt-2`} disabled={index.loading||index.error} value={field.value} onChange={e=>field.set(e.target.value)}><option value="">紐付けなし</option>{field.value&&!field.items.some(i=>i.id===field.value)&&<option value={field.value}>無効な関連付け（選び直すか解除してください）</option>}{field.items.map(item=>{
   if(hiddenPost(item))return item.id===field.value?<option key={item.id} value={item.id} disabled>非表示のドキュメント</option>:null
   return <option key={item.id} value={item.id}>{item.title}</option>
  })}</select></label>)}
  {(current.document||current.task)&&<button className="action-danger w-full" type="button" onClick={clear}>この行の関連付けを解除する</button>}
  {error&&<p role="alert" className="text-sm text-status-failed">{error}</p>}
  <button className="action-primary w-full" disabled={index.loading||index.error} type="submit">関連付けを保存する</button>
 </form></TaskDetailDialog>
}
