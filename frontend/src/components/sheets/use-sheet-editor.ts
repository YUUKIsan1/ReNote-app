'use client'
import {useCallback,useEffect,useRef,useState} from 'react'
import {parseSheetData,type SavedSheet,type SheetData} from '../../../../shared/document-sheet.ts'
import {ApiException} from '@/lib/api/client'
import {saveSheet} from '@/lib/documents/sheets'

/** One acknowledged revision, one retryable flight, and edits queued behind it. */
export function useSheetEditor(owner: string,documentId: string,initial: SavedSheet,deferValidationErrors = false) {
  const [data,setData]=useState(initial.data)
  const [saving,setSaving]=useState(false)
  const [error,setError]=useState<string|null>(null)
  const [validationError,setValidationError]=useState(false)
  const [sequence,setSequence]=useState(0)
  const [dirty,setDirty]=useState(false)
  const [revision,setRevision]=useState(initial.revision)
  const current=useRef(initial.data),confirmed=useRef(initial),busy=useRef(false),alive=useRef(true)
  const flight=useRef<{data:SheetData;revision:number;operation:string}|null>(null)
  useEffect(()=>{alive.current=true;return()=>{alive.current=false}},[])
  const edit=useCallback((change:(data:SheetData)=>SheetData)=>{
    current.current=change(current.current)
    setData(current.current);setDirty(true);setError(null);setValidationError(false);setSequence(n=>n+1)
  },[])
  const save=useCallback(async()=>{
    if(busy.current) return
    try {
      if(!flight.current) flight.current={data:parseSheetData(current.current),revision:confirmed.current.revision,operation:crypto.randomUUID()}
    } catch(cause) {setValidationError(true);setError(cause instanceof Error?cause.message:'入力内容を確認してください。');return}
    const sent=flight.current
    busy.current=true;setSaving(true);setError(null);setValidationError(false)
    try {
      const next=await saveSheet(owner,documentId,sent.data,sent.revision,sent.operation)
      if(!alive.current) return
      confirmed.current=next;flight.current=null;setRevision(next.revision)
      let clean=false
      try {clean=JSON.stringify(parseSheetData(current.current))===JSON.stringify(sent.data)} catch {/* A new partial edit must stay pending. */}
      if(clean) {current.current=next.data;setData(next.data);setDirty(false)}
      else {setDirty(true);setSequence(n=>n+1)}
    } catch(cause) {
      if(alive.current) {
        // A validated 422 rolled back before committing: corrected edits can use
        // a fresh operation. Ambiguous transport/5xx failures must still replay.
        if(cause instanceof ApiException && cause.status===422 && cause.error.code==='validation_failed') flight.current=null
        setError(cause instanceof Error?cause.message:'保存できませんでした。手元の変更を残して再試行してください。')
      }
    } finally {
      busy.current=false;if(alive.current) setSaving(false)
    }
  },[owner,documentId])
  useEffect(()=>{
    if(!dirty || saving || error) return
    const timer=setTimeout(()=>void save(),600)
    return()=>clearTimeout(timer)
  },[dirty,saving,error,sequence,save])
  return {data,dirty,saving,error:deferValidationErrors&&validationError?null:error,edit,save,revision}
}
