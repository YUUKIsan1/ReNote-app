import { ApiException, apiFetchForOwner } from '@/lib/api/client'
import { parseSheetData, type SavedSheet, type SheetData } from '../../../../shared/document-sheet.ts'
import type { DocumentDetail } from '@/types/document'
export type SheetEnvelope = { document: DocumentDetail; sheet: SavedSheet }
function envelope(value: SheetEnvelope): SheetEnvelope {
  if (value?.document?.content_format !== 'sheet' || !Number.isSafeInteger(value.sheet?.revision) || value.sheet.revision < 0) throw new ApiException(503,{code:'sheet_unavailable',message:'スプシを読み込めません。対応APIの準備後に再取得してください。'})
  return {...value,sheet:{revision:value.sheet.revision,data:parseSheetData(value.sheet.data)}}
}
export async function sheetAvailable(owner: string): Promise<boolean> {
  const result=await apiFetchForOwner<{sheet_capabilities?:{enabled?:boolean}}>('/api/v1/documents?capabilities=sheet',owner,{cache:'no-store'})
  return result.sheet_capabilities?.enabled === true
}
export async function readSheet(owner: string, documentId: string): Promise<SheetEnvelope> {
  return envelope(await apiFetchForOwner<SheetEnvelope>(`/api/v1/documents/${encodeURIComponent(documentId)}?include=sheet`,owner,{cache:'no-store'}))
}
export async function createSheet(owner: string, title: string, projectId: string | null, data: SheetData, key: string): Promise<SheetEnvelope> {
  return envelope(await apiFetchForOwner<SheetEnvelope>('/api/v1/documents',owner,{method:'POST',headers:{'Idempotency-Key':key},body:JSON.stringify({document:{title,project_id:projectId,content_format:'sheet',sheet:parseSheetData(data)}})}))
}
export async function saveSheet(owner: string, documentId: string, sheet: SheetData, revision: number, operation: string): Promise<SavedSheet> {
  const sent=parseSheetData(sheet)
  const result=envelope(await apiFetchForOwner<SheetEnvelope>(`/api/v1/documents/${encodeURIComponent(documentId)}`,owner,{method:'PATCH',body:JSON.stringify({document:{sheet:sent,sheet_revision:revision,client_operation_id:operation}})}))
  // A replay returns the persisted post-save revision, just like the original ACK.
  if (result.document.id !== documentId || result.sheet.revision !== revision + 1 || JSON.stringify(result.sheet.data) !== JSON.stringify(sent)) throw new ApiException(409,{code:'sheet_revision_conflict',message:'保存のリビジョンを確認できません。手元の内容を残して再取得してください。'})
  return result.sheet
}
