'use client'
import { ActionLabel } from "@/components/common/ActionFeedback"
import Link from 'next/link'
import {useRouter} from 'next/navigation'
import {useEffect,useRef,useState} from 'react'
import {ArrowLeft,Table2,FileText} from 'lucide-react'
import {SHEET_TEMPLATES,type SheetTemplateKind,createSheetTemplate,parseSheetData,sheetIdValid,type SheetData} from '../../../../shared/document-sheet.ts'
import {ApiException,apiFetchForOwner} from '@/lib/api/client'
import {createSheet,sheetAvailable} from '@/lib/documents/sheets'
import {documentCreateHref} from '@/lib/documents/document-create'
import {projectDocumentsPath} from '@/lib/projects/project-view'
import {PROJECTS_CHANGED_EVENT} from '@/lib/projects/events'
import {useIsOffline} from '@/lib/pwa/online-status'
import {useUnsavedChangesGuard,readUnsavedDraft,clearUnsavedDraft} from '@/components/documents/DocumentEditToolbar'
import {SheetOwner} from './SheetOwner'
import {DOCUMENT_DRAFT_PREFIX} from '@/lib/documents/unsaved-draft'
import {SHEET_BUTTON,SHEET_FIELD,SHEET_PRIMARY_BUTTON} from './sheet-controls'
export {SHEET_BUTTON,SHEET_FIELD} from './sheet-controls'
import {SheetImportDialog} from './SheetImportDialog'
export function NewSheetClient({initialProjectId='',returnToProject=false,initialImportOpen=false}:{initialProjectId?:string;returnToProject?:boolean;initialImportOpen?:boolean}) {return <SheetOwner>{owner=><OwnedNewSheet key={owner} owner={owner} initialProjectId={initialProjectId} returnToProject={returnToProject} initialImportOpen={initialImportOpen}/>}</SheetOwner>}
function OwnedNewSheet({owner,initialProjectId,returnToProject,initialImportOpen}:{owner:string;initialProjectId:string;returnToProject:boolean;initialImportOpen:boolean}) {
 const router=useRouter(),offline=useIsOffline(),attempted=useRef(false),inFlight=useRef(false),alive=useRef(true)
 const [title,setTitle]=useState(''),[projectId,setProjectId]=useState(initialProjectId),[projects,setProjects]=useState<{id:string;name:string}[]>([])
 const [template,setTemplate]=useState<SheetTemplateKind>('instagram'),[data,setData]=useState(()=>createSheetTemplate('instagram')),[operation,setOperation]=useState(()=>crypto.randomUUID())
 const [importOpen,setImportOpen]=useState(initialImportOpen)
 const [ready,setReady]=useState<boolean|null>(null),[error,setError]=useState<string|null>(null),[saving,setSaving]=useState(false),[dirty,setDirty]=useState(false)
 useEffect(()=>{alive.current=true;return()=>{alive.current=false}},[])
 const key=`${DOCUMENT_DRAFT_PREFIX}sheet-new:${owner}:${returnToProject?initialProjectId:'global'}`
 const {markSaved}=useUnsavedChangesGuard(dirty,key,{title,projectId,template,data,operation},owner)
 useEffect(()=>{let active=true;void sheetAvailable(owner).then(value=>{if(active)setReady(value)}).catch(()=>{if(active){setReady(false);setError('スプシの準備状態を確認できません。再読み込みしてください。')}});void apiFetchForOwner<{projects:{id:string;name:string}[]}>('/api/v1/projects',owner,{cache:'no-store'}).then(result=>{if(active)setProjects(result.projects??[])}).catch(()=>{});void readUnsavedDraft<{title:string;projectId:string;template:SheetTemplateKind;data:SheetData;operation:string}>(key).then(draft=>{if(!active||!draft)return;try{const restored=parseSheetData(draft.data);setData(restored);setTitle(draft.title??'');setTemplate(SHEET_TEMPLATES.some(t=>t.id===draft.template)?draft.template:'instagram');setProjectId(returnToProject?initialProjectId:draft.projectId??initialProjectId);if(sheetIdValid(draft.operation))setOperation(draft.operation);setDirty(true)}catch{/* Ignore an invalid local draft. */}});return()=>{active=false}},[owner,key,initialProjectId,returnToProject])
 const pageHref=documentCreateHref(projectId,returnToProject)
 async function create() {
  if(!ready||offline||inFlight.current||!title.trim())return
  inFlight.current=true;attempted.current=true;setSaving(true);setError(null)
  try {
   const result=await createSheet(owner,title.trim(),projectId||null,data,operation)
   if(!alive.current)return
   markSaved();clearUnsavedDraft(key);window.dispatchEvent(new Event(PROJECTS_CHANGED_EVENT))
   router.push(returnToProject&&initialProjectId?projectDocumentsPath(initialProjectId,result.document.id):`/documents/${result.document.id}${projectId?`?project_id=${encodeURIComponent(projectId)}`:''}`)
  }catch(cause){setError(cause instanceof ApiException&&cause.error.code==='idempotency_key_reused'?'この作成キーは別の内容で使用されています。入力を戻して再確認するか、ドキュメント一覧で作成済みのページを確認してください。':cause instanceof Error?cause.message:'スプシを作成できませんでした。入力内容を残して再試行してください。');inFlight.current=false}finally{setSaving(false)}
 }
 return <main className="mx-auto w-full max-w-3xl space-y-6 px-4 py-5 pb-[calc(6rem+env(safe-area-inset-bottom))] md:px-8">
  <Link className={SHEET_BUTTON} href={returnToProject&&initialProjectId?projectDocumentsPath(initialProjectId):'/documents'}><ArrowLeft aria-hidden className="h-4 w-4"/>ドキュメントに戻る</Link>
  <div className="flex gap-2"><Link className={SHEET_BUTTON} href={pageHref}><FileText aria-hidden className="h-4 w-4"/>ページ</Link><span className={`${SHEET_BUTTON} border-brand bg-brand/10 text-brand`}><Table2 aria-hidden className="h-4 w-4"/>スプシ</span></div>
  <div><h1 className="text-2xl font-semibold text-text-primary">スプシを作成</h1><p className="mt-2 text-sm leading-6 text-text-secondary">管理したい内容を行と列で整理します。投稿は自分で行い、ここでは素材と進捗を管理します。</p></div>
  {ready===null&&<p role="status" className="text-sm text-text-secondary">準備状態を確認しています…</p>}
  {ready===false&&<div role="status" className="rounded-lg border border-border-default bg-card p-4 text-sm leading-6 text-text-secondary">スプシは準備中です。対応API・SQLの準備後に作成できます。今はページを作成できます。</div>}
  {error&&<p role="alert" className="text-sm leading-6 text-status-failed">{error}</p>}
  <button className={`${SHEET_BUTTON} w-full`} type="button" disabled={saving||offline||ready!==true||Boolean(error)} onClick={()=>setImportOpen(true)}>CSV・スプシから取り込む</button>
  <form className="space-y-5" onSubmit={event=>{event.preventDefault();void create()}}>
   <label className="block text-sm font-medium text-text-primary">シート名<input className={`${SHEET_FIELD} mt-2`} maxLength={200} required disabled={saving} placeholder="例：インスタ運用管理" value={title} onChange={e=>{setTitle(e.target.value);setDirty(true)}}/></label>
   <label className="block text-sm font-medium text-text-primary">プロジェクト<select className={`${SHEET_FIELD} mt-2`} value={projectId} disabled={saving||returnToProject} onChange={e=>{setProjectId(e.target.value);setDirty(true)}}><option value="">未設定</option>{initialProjectId&&!projects.some(p=>p.id===initialProjectId)&&<option value={initialProjectId}>選択したプロジェクト</option>}{projects.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
   {data.rows.length===0&&<fieldset disabled={saving} className="space-y-3"><legend className="mb-2 text-sm font-medium text-text-primary">はじめの構成</legend>{SHEET_TEMPLATES.map(({id:kind,name,description})=><label key={kind} className={`flex min-h-16 cursor-pointer items-center gap-3 rounded-lg border bg-card p-4 ${template===kind?'border-brand':'border-border-default'}`}><input type="radio" name="sheet-template" value={kind} checked={template===kind} onChange={()=>{setTemplate(kind);setData(createSheetTemplate(kind));if(!attempted.current)setOperation(crypto.randomUUID());setDirty(true)}}/><span><span className="block text-sm font-semibold text-text-primary">{name}</span><span className="mt-1 block text-xs leading-5 text-text-secondary">{description}</span></span></label>)}</fieldset>}
   {data.rows.length>0?<p role="status" className="text-sm text-text-secondary">取込済み：{data.columns.length}列・{data.rows.length}行。シート名を入力して作成してください。</p>:<p className="text-xs leading-5 text-text-muted">空のシートを作成するか、CSV / TSVを取り込めます。列は後から追加・編集できます。数式は実行しません。</p>}
   {offline&&<p role="status" className="text-sm text-text-secondary">オンラインに戻ってから、作成や取り込みを行ってください。</p>}
   <button aria-busy={saving} className={`${SHEET_PRIMARY_BUTTON} w-full`} disabled={ready!==true||saving||offline||!title.trim()} type="submit"><ActionLabel busy={saving} pendingText="作成中…">スプシを作成する</ActionLabel></button>
  </form>
  {importOpen&&ready===true&&!offline&&<SheetImportDialog owner={owner} onClose={()=>setImportOpen(false)} onApply={next=>{if(saving||offline||attempted.current)return;setData(next);setTemplate('custom');setOperation(crypto.randomUUID());setDirty(true);setImportOpen(false)}}/>}
 </main>
}
