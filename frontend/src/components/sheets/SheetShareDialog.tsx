'use client'
import { ActionLabel } from "@/components/common/ActionFeedback"
import {useEffect,useRef,useState} from 'react'
import {TaskDetailDialog} from '@/components/tasks/TaskDetailDialog'
import {createSupabaseBrowserClient} from '@/lib/supabase/client'
import {ownedSheetCsv,downloadSheetCsv} from '@/lib/documents/sheet-export'
import {useIsOffline} from '@/lib/pwa/online-status'
import type {SheetData} from '../../../../shared/document-sheet.ts'
import {SHEET_BUTTON,SHEET_PRIMARY_BUTTON} from './sheet-controls'

/** Prepare privately first; the final click invokes share synchronously, preserving activation. */
export function SheetShareDialog({owner,documentId,data,unsaved=false,onClose}:{owner:string;documentId:string;data:SheetData;unsaved?:boolean;onClose:()=>void}) {
 const offline=useIsOffline(),invalid=useRef(false),flight=useRef(false)
 const [prepared,setPrepared]=useState<{csv:string;file:File;canShare:boolean}|null>(null),[error,setError]=useState<string|null>(null),[sending,setSending]=useState(false)
 useEffect(()=>{
  let active=true
  invalid.current=false
  const {data:subscription}=createSupabaseBrowserClient().auth.onAuthStateChange((_event,session)=>{
   if(session?.user.id!==owner){invalid.current=true;setPrepared(null);setError('ログイン状態が変わりました。閉じてから開き直してください。')}
  })
  void ownedSheetCsv(owner,documentId,data).then(csv=>{
   if(!active||invalid.current)return
   const file=new File(['\uFEFF',csv],'renote-sheet.csv',{type:'text/csv;charset=utf-8'})
   let canShare=false
   try{canShare=typeof navigator.share==='function'&&typeof navigator.canShare==='function'&&navigator.canShare({files:[file]})}catch{}
   setPrepared({csv,file,canShare})
  }).catch(()=>{if(active)setError('CSVを書き出せませんでした。接続とログイン状態、入力内容を確認してください。')})
  return()=>{active=false;invalid.current=true;subscription.subscription.unsubscribe()}
 },[owner,documentId,data])
 function share(){
  if(!prepared||!prepared.canShare||offline||invalid.current||flight.current||!navigator.onLine)return
  flight.current=true;setSending(true);setError(null)
  try{
   // Keep this call before any await, including authentication or capability checks.
   void navigator.share({files:[prepared.file]}).then(()=>{if(!invalid.current)onClose()}).catch(cause=>{if(!invalid.current&&cause?.name!=='AbortError')setError('共有できませんでした。「CSVをダウンロード」から保存してください。')}).finally(()=>{flight.current=false;if(!invalid.current)setSending(false)})
  }catch{flight.current=false;setSending(false);setError('共有できませんでした。「CSVをダウンロード」から保存してください。')}
 }
 return <TaskDetailDialog presentation="modal" size="compact" title="CSVファイルを共有" onClose={()=>{if(!sending)onClose()}}><div className="space-y-4">
  <p className="text-sm leading-6 text-text-secondary">このシートの全列・全行をCSVにして、Googleスプレッドシートや「ファイル」に送れます。共有先は次の画面で選びます。</p>
  {unsaved&&<p className="text-sm leading-6 text-text-secondary">未保存の内容を含みます。ReNoteへの保存は完了していません。</p>}
  {offline&&<p role="status" className="text-sm text-text-secondary">オンラインに戻ってから書き出してください。</p>}
  {error&&<p role="alert" className="text-sm leading-6 text-status-failed">{error}</p>}
  {!prepared&&!error&&<p role="status" className="text-sm text-text-secondary">所有権を確認してCSVを準備しています…</p>}
  {prepared&&!prepared.canShare&&<p role="status" className="text-sm leading-6 text-text-secondary">この端末ではファイル共有を使えません。CSVをダウンロードし、Googleスプレッドシートや「ファイル」から開いてください。</p>}
  {prepared?.canShare&&<button aria-busy={sending} type="button" className={`${SHEET_PRIMARY_BUTTON} w-full`} disabled={offline||sending} onClick={share}><ActionLabel busy={sending} pendingText="共有中…">共有する</ActionLabel></button>}
  {prepared&&<button type="button" className={`${SHEET_BUTTON} w-full`} disabled={offline||sending} onClick={()=>{if(!invalid.current&&navigator.onLine){try{downloadSheetCsv(prepared.csv)}catch{setError('CSVを保存できませんでした。ブラウザーのダウンロード設定を確認してください。')}}}}>CSVをダウンロード</button>}
 </div></TaskDetailDialog>
}
