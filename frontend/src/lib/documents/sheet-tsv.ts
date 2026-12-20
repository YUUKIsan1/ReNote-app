import {parseSheetData,type SheetCell,type SheetData} from '../../../../shared/document-sheet.ts'
/** Quoted TSV preserves embedded tabs/newlines when pasted into Google Sheets. */
export function sheetTsv(raw:SheetData):string {
 const data=parseSheetData(raw)
 const field=(value:SheetCell)=>{
  let text=typeof value==='boolean'?(value?'TRUE':'FALSE'):String(value??'')
  if(typeof value==='string'&&/^[\s\u0000-\u001f]*[=+@-]/.test(text))text="'"+text
  return '"'+text.replace(/"/g,'""')+'"'
 }
 return [data.columns.map(c=>field(c.name)),...data.rows.map(row=>data.columns.map(c=>field(row.cells[c.id])))].map(row=>row.join('\t')).join('\r\n')+'\r\n'
}
