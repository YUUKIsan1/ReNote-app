'use client'
import { LoadingRows } from "@/components/common/LoadingRows"
import { ActionLabel, RetryLabel } from "@/components/common/ActionFeedback"
import Link from 'next/link'
import {useCallback,useEffect,useRef,useState} from 'react'
import {useRouter} from 'next/navigation'
import {DocumentActionsMenu} from '@/components/documents/DocumentActionsMenu'
import {TaskDetailDialog,useTaskDetailCloseGuard} from '@/components/tasks/TaskDetailDialog'
import {PROJECTS_CHANGED_EVENT} from '@/lib/projects/events'
import {Table2,Columns3,Plus,ArrowLeft,RefreshCw} from 'lucide-react'
import {sheetTsv} from '@/lib/documents/sheet-tsv'
import {SheetImportDialog} from './SheetImportDialog'
import {SheetShareDialog} from './SheetShareDialog'
import {ownedSheetCsv,downloadSheetCsv} from '@/lib/documents/sheet-export'
import {useSheetLinkIndex,SheetRowLinkSummary,SheetRowLinksDialog} from './SheetRowLinks'
import {SheetBotRequests} from '@/components/sheets/SheetBotRequests'
import {SheetOwner} from './SheetOwner'
import {DOCUMENT_DRAFT_PREFIX} from '@/lib/documents/unsaved-draft'
import {useSheetEditor} from './use-sheet-editor'
import {SheetCellInput} from './SheetCellInput'
import {SheetColumnsDialog} from './SheetColumnsDialog'
import {SHEET_BUTTON,SHEET_FIELD} from './NewSheetClient'
import {readSheet,type SheetEnvelope} from '@/lib/documents/sheets'
import {apiFetchForOwner} from '@/lib/api/client'
import {useIsOffline} from '@/lib/pwa/online-status'
import {useConfirmDialog} from '@/components/common/ConfirmDialogProvider'
import {useUnsavedChangesGuard,readUnsavedDraft,clearUnsavedDraft} from '@/components/documents/DocumentEditToolbar'
import {MarkdownContent} from '@/components/markdown/MarkdownContent'
import {usePopupEditGuard} from '@/lib/navigation/use-popup-edit-guard'
import {notifyDocumentsChanged} from '@/lib/documents/events'
import {projectDocumentsPath} from '@/lib/projects/project-view'
import {sheetLinkKind,parseSheetData,sheetSummary,SHEET_LIMITS,type SheetData} from '../../../../shared/document-sheet.ts'
import type {DocumentDetail} from '@/types/document'

export function DocumentSheetClient({documentId,projectId,owner,embedded=false,onClose}:{documentId:string;projectId?:string;owner?:string;embedded?:boolean;/** Set inside DocumentPopup. */onClose?:()=>void}) {
 return owner?<OwnedSheet key={`${owner}:${documentId}`} owner={owner} documentId={documentId} projectId={projectId} embedded={embedded} onClose={onClose}/>:<SheetOwner>{current=><OwnedSheet key={`${current}:${documentId}`} owner={current} documentId={documentId} projectId={projectId} embedded={embedded}/>}</SheetOwner>
}
function OwnedSheet({owner,documentId,projectId,embedded,onClose}:{owner:string;documentId:string;projectId?:string;embedded:boolean;onClose?:()=>void}) {
 const [page,setPage]=useState<{envelope:SheetEnvelope|null;fallback:DocumentDetail|null;error:string|null}>({envelope:null,fallback:null,error:null}),[attempt,setAttempt]=useState(0)
 useEffect(()=>{let active=true;void readSheet(owner,documentId).then(value=>{if(value.document.id!==documentId||(embedded&&projectId&&value.document.project?.id!==projectId))throw Error('Document mismatch');if(active)setPage({envelope:value,fallback:null,error:null})}).catch(async()=>{
  try {const result=await apiFetchForOwner<{document:DocumentDetail}>(`/api/v1/documents/${encodeURIComponent(documentId)}`,owner,{cache:'no-store'});if(result.document.id!==documentId||(embedded&&projectId&&result.document.project?.id!==projectId))throw Error('Document mismatch');if(active)setPage({envelope:null,fallback:result.document,error:'表の編集準備ができていません。本文の控えを表示しています。対応API・SQLの準備後に再取得してください。'})}
  catch {if(active)setPage({envelope:null,fallback:null,error:'スプシを読み込めません。削除済みか、アクセス権がない可能性があります。'})}
 });return()=>{active=false}},[owner,documentId,projectId,embedded,attempt])
 const retry=()=>{setPage({envelope:null,fallback:null,error:null});setAttempt(n=>n+1)}
 if(page.envelope)return <SheetEditor key={`${documentId}:${attempt}`} owner={owner} envelope={page.envelope} projectId={projectId} embedded={embedded} onClose={onClose} onReload={retry}/>
 return <section className="min-w-0 space-y-4 p-4">{!embedded&&<Link className={SHEET_BUTTON} href={projectId?projectDocumentsPath(projectId):'/documents'}>ドキュメントに戻る</Link>}{page.error?<><p role="alert" className="text-sm leading-6 text-text-secondary">{page.error}</p><button className={SHEET_BUTTON} type="button" onClick={retry}><RetryLabel /></button>{page.fallback&&<article className="min-w-0"><h1 className="text-xl font-semibold text-text-primary">{page.fallback.title}</h1><MarkdownContent className="mt-4" markdown={page.fallback.body??page.fallback.excerpt??""}/></article>}</>:<LoadingRows label="スプシを読み込んでいます…" />}</section>
}
function SheetEditor({owner,envelope,projectId,embedded,onClose,onReload}:{owner:string;envelope:SheetEnvelope;projectId?:string;embedded:boolean;onClose?:()=>void;onReload:()=>void}) {
 const [editing,setEditing]=useState(false)
 const editor=useSheetEditor(owner,envelope.document.id,envelope.sheet,editing),offline=useIsOffline(),confirm=useConfirmDialog(),router=useRouter()
 const [metadata,setMetadata]=useState(envelope.document),[rename,setRename]=useState<string|null>(null),[mutating,setMutating]=useState(false),[metadataError,setMetadataError]=useState<string|null>(null)
 const alive=useRef(true)
 useEffect(()=>{alive.current=true;return()=>{alive.current=false}},[])
 const [columnsOpen,setColumnsOpen]=useState(false),[newName,setNewName]=useState(''),[selected,setSelected]=useState<Set<string>>(new Set()),[active,setActive]=useState<string|null>(null),[notice,setNotice]=useState<string|null>(null),[restored,setRestored]=useState<{raw:unknown;data:SheetData|null;revision:number}|null>(null),[backupChecked,setBackupChecked]=useState(false)
 const [linkRow,setLinkRow]=useState<string|null>(null)
 const [exporting,setExporting]=useState(false),[importOpen,setImportOpen]=useState(false),[shareOpen,setShareOpen]=useState(false)
 const importBlocked=offline||editor.dirty||editor.saving||Boolean(editor.error)||mutating||!backupChecked||Boolean(restored)
 const linkProjectId=envelope.document.project?.id
 const linkIndex=useSheetLinkIndex(owner,linkProjectId,Boolean(linkRow||editor.data.columns.some(c=>sheetLinkKind(c))))
 const newNameRef=useRef(''),draftKey=`${DOCUMENT_DRAFT_PREFIX}sheet:${owner}:${envelope.document.id}`
 const dirty=editor.dirty
 useUnsavedChangesGuard(dirty,draftKey,{data:editor.data,revision:editor.revision},owner,!onClose)
 usePopupEditGuard(Boolean(onClose)&&dirty)
 const latest=useRef({editor,offline})
 useEffect(()=>{latest.current={editor,offline}})
 // Closing the popup finishes the pending autosave first; ask only when it cannot be saved.
 const confirmClose=useCallback(async()=>{
  const deadline=Date.now()+10_000
  while(latest.current.editor.dirty&&!latest.current.editor.error&&!latest.current.offline&&Date.now()<deadline){await latest.current.editor.save();await new Promise(resolve=>setTimeout(resolve,50))}
  return !latest.current.editor.dirty||confirm({title:'保存せずに閉じますか？',description:'変更を保存できていません。書きかけはこの端末に残り、次に開いたときに確認できます。',confirmLabel:'保存せずに閉じる'})
 },[confirm])
 useTaskDetailCloseGuard(confirmClose,mutating)
 // Cell edits autosave one by one; refresh the list underneath once, when the popup is left.
 const inPopup=Boolean(onClose),openedRevision=envelope.sheet.revision
 useEffect(()=>()=>{if(inPopup&&latest.current.editor.revision!==openedRevision)notifyDocumentsChanged()},[inPopup,openedRevision])
 useEffect(()=>{let active=true;void readUnsavedDraft<{data:SheetData;revision:number}>(draftKey).then(value=>{if(!active)return;if(value){try{const data=parseSheetData(value.data);if(JSON.stringify(data)!==JSON.stringify(envelope.sheet.data))setRestored({raw:value.data,data,revision:value.revision})}catch{setRestored({raw:value.data,data:null,revision:value.revision})}}setBackupChecked(true)}).catch(()=>{if(active)setBackupChecked(true)});return()=>{active=false}},[draftKey,envelope.sheet.data])
 useEffect(()=>{if(backupChecked&&!dirty&&!restored)clearUnsavedDraft(draftKey)},[backupChecked,dirty,restored,draftKey])
 const botBlockReason=offline?'オンラインに戻ってから依頼してください。':mutating?'シートの変更が完了してから依頼してください。':!backupChecked||restored?'端末の書きかけを確認してから依頼してください。':editor.error?'シートを保存できていません。保存を再試行してから依頼してください。':editor.saving?'シートを保存しています。保存完了後に依頼できます。':dirty?'未保存の変更があります。自動保存が完了してから依頼してください。':null
 const counts=sheetSummary(editor.data),statusColumn=editor.data.columns.find(c=>c.role==='status'),allSelected=editor.data.rows.length>0&&editor.data.rows.every(row=>selected.has(row.id))
 const back=projectId&&envelope.document.project?.id===projectId?projectDocumentsPath(projectId):'/documents'
 const Heading=embedded?'h2':'h1'
 function addRow() {const name=newNameRef.current.trim();if(!name||offline||mutating||editor.data.rows.length>=SHEET_LIMITS.rows)return;newNameRef.current='';setNewName('');const id=crypto.randomUUID();editor.edit(data=>({...data,rows:[...data.rows,{id,cells:Object.fromEntries(data.columns.map(c=>[c.id,c.role==='title'?name:c.role==='status'?'未着手':null]))}]}));setActive(id)}
 function setCell(rowId:string,columnId:string,value:Parameters<typeof SheetCellInput>[0]['value']) {editor.edit(data=>({...data,rows:data.rows.map(row=>row.id===rowId?{...row,cells:{...row.cells,[columnId]:value}}:row)}))}
 async function removeRows() {if(offline||selected.size===0)return;if(await confirm({title:`${selected.size}行を削除しますか？`,description:'選択した行の内容が削除されます。',confirmLabel:'削除する'})){editor.edit(data=>({...data,rows:data.rows.filter(row=>!selected.has(row.id))}));setSelected(new Set())}}
 function applyColumns(data:SheetData) {editor.edit(()=>data);setColumnsOpen(false)}
 async function reload() {if(!dirty||await confirm({title:'最新の内容を読み直しますか？',description:'手元の変更は置き換わります。必要なら先に「変更をコピー」で控えを残してください。',confirmLabel:'読み直す'})){clearUnsavedDraft(draftKey);onReload()}}
 async function updateMetadata(patch:{title?:string;closed?:boolean}) {
  if(mutating||dirty||editor.saving||offline)return
  setMutating(true);setMetadataError(null)
  try {const result=await apiFetchForOwner<{document:DocumentDetail}>(`/api/v1/documents/${envelope.document.id}`,owner,{method:'PATCH',body:JSON.stringify({document:patch})});if(!alive.current)return;setMetadata(result.document);setRename(null);window.dispatchEvent(new Event(PROJECTS_CHANGED_EVENT));notifyDocumentsChanged()}
  catch {if(alive.current)setMetadataError('変更を保存できませんでした。接続を確認して再試行してください。')}
  finally {if(alive.current)setMutating(false)}
 }
 async function deleteSheet() {
  if(mutating||dirty||editor.saving||offline||!await confirm({title:'スプシを削除しますか？',description:'すべての行・列とドキュメントが削除されます。',confirmLabel:'削除する'}))return
  setMutating(true);setMetadataError(null)
  try {await apiFetchForOwner(`/api/v1/documents/${envelope.document.id}`,owner,{method:'DELETE'});if(!alive.current)return;clearUnsavedDraft(draftKey);window.dispatchEvent(new Event(PROJECTS_CHANGED_EVENT));notifyDocumentsChanged();if(onClose)onClose();else router.push(back)}
  catch {if(alive.current){setMutating(false);setMetadataError('削除できませんでした。接続を確認して再試行してください。')}}
 }
 async function exportCsv(download:boolean,tsv=false) {
  if(exporting||offline)return
  setExporting(true)
  const warning=dirty||editor.error||editor.saving?' 未保存の内容を含みます。ReNoteへの保存は完了していません。':''
  try {
   const csv=await ownedSheetCsv(owner,envelope.document.id,editor.data);if(!alive.current)return
   try {if(download)downloadSheetCsv(csv);else await navigator.clipboard.writeText(tsv?sheetTsv(editor.data):csv)}
   catch {if(alive.current)setNotice(download?'CSVをダウンロードできませんでした。もう一度お試しください。':tsv?'TSVをコピーできませんでした。CSVのダウンロードをお試しください。':'CSVをコピーできませんでした。ダウンロードをお試しください。');return}
   if(alive.current)setNotice((download?'CSVをダウンロードしました。':tsv?'TSVをコピーしました。':'CSVをコピーしました。')+warning)
  }
  catch {if(alive.current)setNotice('CSVを書き出せませんでした。サーバーでシートを確認できないか、入力内容に問題があります。接続とログイン状態、入力内容を確認して再試行してください。')}
  finally {if(alive.current)setExporting(false)}
 }
 async function copy() {try{await navigator.clipboard.writeText(JSON.stringify(editor.data,null,2));setNotice('手元の変更をコピーしました。')}catch{setNotice('コピーできませんでした。再試行するか、この画面を開いたまま接続を確認してください。')}}
 return <section className={`min-w-0 space-y-4 ${embedded?'':'mx-auto w-full max-w-7xl px-4 py-5 pb-[calc(6rem+env(safe-area-inset-bottom))] md:px-8'}`} aria-label="スプシ">
  {!embedded&&<Link className={SHEET_BUTTON} href={back}><ArrowLeft aria-hidden className="h-4 w-4"/>ドキュメントに戻る</Link>}
  <header className="flex min-w-0 items-start justify-between gap-3"><div className="min-w-0"><Heading className="break-words text-xl font-semibold text-text-primary">{metadata.title||'無題のスプシ'}</Heading>{metadata.project&&<p className="mt-1 text-sm text-text-secondary">{metadata.project.name}</p>}{metadata.closed_at&&<p className="mt-2 text-xs text-text-muted">保管済み</p>}</div><DocumentActionsMenu><div className="grid gap-1"><button className="action-menu" type="button" disabled={importBlocked} onClick={()=>setImportOpen(true)}>取り込む</button><button className="action-menu" type="button" disabled={exporting||offline} onClick={()=>setShareOpen(true)}>共有</button><button className="action-menu" type="button" disabled={exporting||offline} onClick={()=>void exportCsv(false,true)}>TSVをコピー</button><button className="action-menu" type="button" disabled={exporting||offline} onClick={()=>void exportCsv(false)}>CSVをコピー</button><button className="action-menu" type="button" disabled={exporting||offline} onClick={()=>void exportCsv(true)}>CSVをダウンロード</button><p className="max-w-64 px-3 py-2 text-xs leading-5 text-text-muted">編集中の全列・全行を書き出します。数式になる文字列は先頭に &apos; を付けて保護します。</p><p className="max-w-64 px-3 py-2 text-xs leading-5 text-text-secondary">NotionにはPC・Web版の「設定 → インポート → CSV」から取り込めます。</p>{(dirty||editor.error||editor.saving)&&<p className="max-w-64 px-3 py-2 text-xs leading-5 text-text-secondary">未保存の内容を含みます。ReNoteへの保存は完了していません。</p>}<button className="action-menu" disabled={dirty||editor.saving||mutating||offline} type="button" onClick={()=>setRename(metadata.title)}>名前を変更</button><button className="action-menu" disabled={dirty||editor.saving||mutating||offline} type="button" onClick={()=>void updateMetadata({closed:!metadata.closed_at})}>{metadata.closed_at?'保管から戻す':'保管する'}</button><button className="action-menu-danger" disabled={dirty||editor.saving||mutating||offline} type="button" onClick={()=>void deleteSheet()}>スプシを削除</button></div></DocumentActionsMenu></header>
  <SheetBotRequests owner={owner} metadataVersion={metadata.updated_at ?? `${metadata.title}:${metadata.closed_at ?? ""}`} documentId={envelope.document.id} revision={editor.revision} blockedReason={botBlockReason}/>
  <div className="flex flex-wrap items-center justify-between gap-3"><div className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-border-default bg-card px-3 text-sm font-semibold text-text-primary"><Table2 aria-hidden className="h-4 w-4 text-brand"/>テーブル<span className="rounded-md bg-brand/10 px-2 py-1 text-xs text-brand">{editor.data.columns.length}列</span></div><div className="flex gap-2"><button className={SHEET_BUTTON} disabled={offline||editor.saving||mutating} type="button" onClick={()=>setColumnsOpen(true)}><Columns3 aria-hidden className="h-4 w-4"/>列を編集</button><button className={SHEET_BUTTON} disabled={editor.saving||mutating} type="button" onClick={()=>void reload()} aria-label="最新の内容を再取得"><RefreshCw aria-hidden className="h-4 w-4"/></button></div></div>
  <div className="flex flex-wrap items-center justify-between gap-3"><p className="text-xs text-brand">左右スワイプで全列表示</p><div aria-label="件数サマリ" className="flex flex-wrap gap-3 text-xs text-text-secondary"><span>全件 <strong className="text-text-primary">{counts.total}</strong></span>{statusColumn&&<><span>完了 <strong className="text-status-success">{counts.done}</strong></span><span>進行中 <strong className="text-brand">{counts.inProgress}</strong></span><span>未着手 <strong className="text-status-pending">{counts.todo}</strong></span></>}</div></div>
  <p role="status" aria-live="polite" className={`text-xs ${editor.error?'text-status-failed':'text-text-muted'}`}>{editor.error?'保存できていません':offline&&dirty?'オフライン・未保存':editor.saving?'保存中…':dirty?'未保存の変更があります':'自動保存済み'}</p>
  <p className="text-xs text-text-muted">スプシ形式は本文の暗号化に対応していません。</p>
  {offline&&<p className="text-sm text-text-secondary">編集・取り込み・書き出しはオンラインに戻ってから行い、未保存の変更は保存を再試行してください。</p>}
  {restored&&<div className="space-y-2 rounded-lg border border-border-default bg-card p-3 text-sm text-text-secondary"><p>この端末に未保存の変更が残っています。{restored.revision!==editor.revision?'サーバー側も更新されているため、先に内容を確認してください。':''}</p><div className="flex flex-wrap gap-2">{restored.data&&restored.revision===editor.revision&&<button className={SHEET_BUTTON} type="button" onClick={()=>{const saved=restored.data;if(saved)editor.edit(()=>saved);setRestored(null)}}>変更を復元する</button>}<button className={SHEET_BUTTON} type="button" onClick={()=>{void navigator.clipboard.writeText(JSON.stringify(restored.raw,null,2)).then(()=>setNotice('未保存の控えをコピーしました。')).catch(()=>setNotice('コピーできませんでした。'));}}>控えをコピー</button><button className="action-danger" type="button" onClick={()=>{clearUnsavedDraft(draftKey);setRestored(null)}}>控えを破棄</button></div></div>}
  {editor.error&&<div role="alert" className="space-y-3 rounded-lg border border-status-failed/30 bg-status-failed/10 p-3"><p className="text-sm leading-6 text-text-primary">{editor.error}</p><div className="flex flex-wrap gap-2"><button className="action-secondary" type="button" disabled={offline||editor.saving||mutating} onClick={()=>void editor.save()}><RetryLabel /></button><button className={SHEET_BUTTON} type="button" onClick={()=>void copy()}>変更をコピー</button><button className={SHEET_BUTTON} type="button" onClick={()=>void reload()}>最新を読み直す</button></div></div>}
  {metadataError&&rename===null&&<p role="alert" className="text-sm text-status-failed">{metadataError}</p>}
  {notice&&<p role="status" className="text-sm text-text-secondary">{notice}</p>}
  {selected.size>0&&<div className="flex items-center justify-between gap-3"><p className="text-sm text-text-secondary">{selected.size}行を選択中</p><button className="action-danger" disabled={offline||editor.saving||mutating} type="button" onClick={()=>void removeRows()}>選択した行を削除</button></div>}
  <div className="min-w-0 overflow-x-auto overscroll-x-contain rounded-lg border border-border-default" tabIndex={0} role="region" aria-label="スプシの表・左右にスクロールできます">
   <table className="w-full table-fixed border-separate border-spacing-0 text-left"><colgroup>{editor.data.columns.map((c,index)=><col key={c.id} style={{width:index===0?176:c.type==='datetime'?232:192}}/>)}</colgroup><thead><tr>{editor.data.columns.map((c,index)=><th key={c.id} scope="col" className={`border-b border-r border-border-default bg-card px-3 py-3 text-xs font-semibold text-text-secondary ${index===0?'sticky left-0 z-20':''}`}><div className="flex min-h-5 items-center gap-2">{index===0&&<label className="flex min-h-11 min-w-11 items-center justify-center"><input type="checkbox" aria-label="すべての行を選択" checked={allSelected} disabled={editor.data.rows.length===0} onChange={e=>setSelected(e.target.checked?new Set(editor.data.rows.map(r=>r.id)):new Set())}/></label>}<span className="min-w-0 break-words">{c.name}</span></div></th>)}</tr></thead><tbody>{editor.data.rows.map(row=>{const done=statusColumn&&row.cells[statusColumn.id]==='完了';return <tr key={row.id} onFocusCapture={()=>setActive(row.id)} onClick={()=>setActive(row.id)}>{editor.data.columns.map((c,index)=><td key={c.id} className={`border-b border-r border-border-default bg-card p-1 ${index===0?`sticky left-0 z-10 border-l-2 ${active===row.id||selected.has(row.id)?'border-l-brand':'border-l-transparent'}`:''}`}><div className="flex min-w-0 items-center">{index===0&&<label className="flex min-h-11 min-w-11 shrink-0 items-center justify-center"><input type="checkbox" aria-label={`${String(row.cells[editor.data.columns[0].id]??'項目')}を選択`} checked={selected.has(row.id)} onChange={e=>setSelected(old=>{const next=new Set(old);if(e.target.checked)next.add(row.id);else next.delete(row.id);return next})}/></label>}<div className="min-w-0 flex-1">{sheetLinkKind(c)?<p className="break-all px-2 text-xs text-text-muted">{linkProjectId?'関連付けから編集':row.cells[c.id]?'関連付けを解除してください':'未設定'}</p>:<SheetCellInput column={c} value={row.cells[c.id]??null} label={`${c.name}：${String(row.cells[editor.data.columns[0].id]??'項目')}`} completed={Boolean(index===0&&done)} disabled={offline||mutating} onFocusChange={setEditing} onCommit={value=>setCell(row.id,c.id,value)}/>}{index===0&&(linkProjectId||editor.data.columns.some(column=>sheetLinkKind(column)&&row.cells[column.id]))&&<SheetRowLinkSummary canSelect={Boolean(linkProjectId)} data={editor.data} row={row} index={linkIndex} disabled={offline||mutating} onOpen={()=>setLinkRow(row.id)}/>}</div></div></td>)}</tr>})}</tbody></table>
   {editor.data.rows.length===0&&<p className="sticky left-0 w-[min(100%,24rem)] p-5 text-sm text-text-secondary">まだ項目はありません。下の「行を追加」から始めましょう。</p>}
  </div>
  <form className="flex flex-col gap-2 rounded-lg border border-border-default bg-card p-3 sm:flex-row" onSubmit={e=>{e.preventDefault();addRow()}}><input className={`${SHEET_FIELD} sm:flex-1`} aria-label="新しい行の項目名" placeholder="新しい行の項目名を入力" maxLength={200} value={newName} disabled={offline||mutating||editor.data.rows.length>=SHEET_LIMITS.rows} onChange={e=>{newNameRef.current=e.target.value;setNewName(e.target.value)}}/><button className="action-primary" type="submit" disabled={offline||mutating||!newName.trim()||editor.data.rows.length>=SHEET_LIMITS.rows}><Plus aria-hidden className="h-4 w-4"/>行を追加</button></form>
  <p className="text-xs text-text-muted">最大{SHEET_LIMITS.columns}列・{SHEET_LIMITS.rows}行。列名や型は「列を編集」から変更できます。</p>
  {rename!==null&&<TaskDetailDialog presentation="modal" size="compact" title="スプシの名前を変更" onClose={()=>{if(!mutating)setRename(null)}}><form className="space-y-4" onSubmit={e=>{e.preventDefault();if(rename.trim())void updateMetadata({title:rename.trim()})}}><label className="block text-sm text-text-secondary">シート名<input className={`${SHEET_FIELD} mt-2`} autoFocus maxLength={200} required value={rename} disabled={mutating} onChange={e=>setRename(e.target.value)}/></label>{metadataError&&<p role="alert" className="text-sm text-status-failed">{metadataError}</p>}<button aria-busy={mutating} className="action-primary w-full" type="submit" disabled={mutating||!rename.trim()}><ActionLabel busy={mutating} pendingText="保存中…">名前を保存する</ActionLabel></button></form></TaskDetailDialog>}
  {linkRow&&editor.data.rows.some(r=>r.id===linkRow)&&<SheetRowLinksDialog canSelect={Boolean(linkProjectId)} data={editor.data} row={editor.data.rows.find(r=>r.id===linkRow)!} index={linkIndex} onApply={next=>editor.edit(()=>next)} onClose={()=>setLinkRow(null)}/>}
  {importOpen&&<SheetImportDialog owner={owner} documentId={envelope.document.id} existing={editor.data} onClose={()=>setImportOpen(false)} onApply={next=>{if(importBlocked)return;editor.edit(()=>next);setSelected(new Set());setActive(null);setImportOpen(false)}}/>}
  {shareOpen&&<SheetShareDialog owner={owner} documentId={envelope.document.id} data={editor.data} unsaved={dirty||Boolean(editor.error)||editor.saving} onClose={()=>setShareOpen(false)}/>}
  {columnsOpen&&<SheetColumnsDialog data={editor.data} onApply={applyColumns} onClose={()=>setColumnsOpen(false)}/>}
 </section>
}
