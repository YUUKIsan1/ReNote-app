import { readFreshBrowserSessionUserId } from '@/lib/api/client'
import { parseSheetData, sheetCsv, type SheetData } from '../../../../shared/document-sheet.ts'
import { readSheet } from './sheets'

// Recheck the session immediately before exposing private content to the browser.
export async function ownedSheetCsv(owner: string, documentId: string, data: SheetData): Promise<string> {
  if (await readFreshBrowserSessionUserId() !== owner) throw new Error('owner_changed')
  const checked = await readSheet(owner, documentId)
  if (checked.document.id !== documentId) throw new Error('document_mismatch')
  if (await readFreshBrowserSessionUserId() !== owner) throw new Error('owner_changed')
  return sheetCsv(parseSheetData(data))
}
export function downloadSheetCsv(csv: string) {
  const url = URL.createObjectURL(new Blob(['\uFEFF', csv], { type: 'text/csv;charset=utf-8' }))
  try {
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = 'renote-sheet.csv'
    document.body.append(anchor)
    anchor.click()
    anchor.remove()
  } finally { window.setTimeout(() => URL.revokeObjectURL(url), 1000) }
}
