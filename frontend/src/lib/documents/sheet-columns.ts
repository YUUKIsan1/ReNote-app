import {parseSheetData,SHEET_STATUSES,type SheetCell,type SheetColumn,type SheetColumnType,type SheetData} from '../../../../shared/document-sheet.ts'

export type SheetOptionRenames = Record<string, Record<string, string>>
function convert(value: SheetCell, type: SheetColumnType): SheetCell {
  if (value === null || value === '') return null
  if (type === 'text' || type === 'select') return String(value)
  if (type === 'number' && typeof value === 'string') {
    const text = value.trim()
    if (/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(text) && Number.isFinite(Number(text))) return Number(text)
  }
  if (type === 'checkbox' && typeof value === 'string') {
    if (value.trim().toLowerCase() === 'true') return true
    if (value.trim().toLowerCase() === 'false') return false
  }
  return value
}

/** Validate all edits before replacing anything; never silently clear incompatible cells. */
export function applySheetColumns(data: SheetData, proposed: SheetColumn[], renames: SheetOptionRenames = {}): SheetData {
  const columns = proposed.map(column => {
    const next = {...column}
    if (next.type !== 'select') delete next.options
    else if (next.options) next.options = next.options.map(option => option.trim())
    if ((next.role === 'status' && (next.type !== 'select' || JSON.stringify(next.options) !== JSON.stringify(SHEET_STATUSES))) || (next.role === 'due' && next.type !== 'datetime')) delete next.role
    return next
  })
  parseSheetData({version: 1, columns, rows: []})
  const title = columns[0]
  const rows = data.rows.map((row, index) => ({...row, cells: Object.fromEntries(columns.map(column => {
    let value = convert(row.cells[column.id] ?? null, column.type)
    const names = renames[column.id]
    if (column.type === 'select' && typeof value === 'string' && names && Object.hasOwn(names, value)) value = names[value]
    try {
      const checkColumns = column.id === title.id ? [title] : [title, column]
      const cells = {[title.id]: row.cells[title.id], [column.id]: value}
      const checked = parseSheetData({version: 1, columns: checkColumns, rows: [{id: row.id, cells}]})
      return [column.id, checked.rows[0].cells[column.id]]
    } catch (cause) {
      throw new Error(`${column.name}（${index + 1}行目）を変更できません。${cause instanceof Error ? cause.message : '値を確認してください。'} 元の値を編集してから、もう一度お試しください。`)
    }
  }))}))
  return parseSheetData({version: 1, columns, rows})
}
