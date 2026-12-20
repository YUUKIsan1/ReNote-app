import {sheetLinkId,type SheetCell,type SheetLinkKind} from '../../../../shared/document-sheet.ts'

// Display only: resolve the ID against the owned Project index and generate a
// local app path. Never navigate to this input's host or use this for writes.
// Server writes continue to enforce their explicit frontend-origin allowlist.
export function sheetReferenceId(value:SheetCell,kind:SheetLinkKind):string|null {
  if(typeof value!=='string')return null
  try {
    const url=new URL(value)
    if(!['https:','http:'].includes(url.protocol))return null
    return sheetLinkId(value,kind,[url.origin])
  }catch{return null}
}
