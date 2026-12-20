import assert from 'node:assert/strict'
import test from 'node:test'
import {createSheetTemplate,SHEET_LINK_COLUMNS} from '../../../../shared/document-sheet.ts'
import {applySheetColumns} from './sheet-columns.ts'

function fixture(value: string | number | boolean | null = '12') {
  const data = createSheetTemplate('instagram')
  const column = data.columns[4]
  data.rows = [{id: crypto.randomUUID(), cells: Object.fromEntries(data.columns.map(c => [c.id, c.role === 'title' ? '投稿案' : c.role === 'status' ? '未着手' : c.id === column.id ? value : null]))}]
  return {data, column}
}
test('populated column conversion preserves IDs and leaves the original unchanged', () => {
  const {data, column} = fixture()
  const before = structuredClone(data)
  const result = applySheetColumns(data, data.columns.map(c => c.id === column.id ? {...c, type: 'number'} : c))
  assert.equal(result.rows[0].cells[column.id], 12)
  assert.equal(result.rows[0].id, data.rows[0].id)
  assert.deepEqual(data, before)
})
test('an incompatible conversion is atomic and identifies the column and row', () => {
  const {data, column} = fixture('変換できない')
  const before = structuredClone(data)
  assert.throws(() => applySheetColumns(data, data.columns.map(c => c.id === column.id ? {...c, type: 'number'} : c)), /メモ.*1行目/)
  assert.deepEqual(data, before)
})
test('changing template columns detaches only their incompatible role', () => {
  const {data} = fixture()
  const status = data.columns[1], due = data.columns[2]
  const result = applySheetColumns(data, data.columns.map(c => c.id === status.id || c.id === due.id ? {...c, type: 'text', options: undefined} : c))
  assert.equal(result.columns[0].role, 'title')
  assert.equal(result.columns[1].role, undefined)
  assert.equal(result.columns[2].role, undefined)
  assert.equal(result.rows[0].cells[status.id], '未着手')
})
test('stable option renames update used cells without replacing other choices', () => {
  const {data} = fixture()
  const status = data.columns[1]
  const result = applySheetColumns(data, data.columns.map(c => c.id === status.id ? {...c, options: ['準備中', '進行中', '完了']} : c), {[status.id]: {'未着手': '準備中'}})
  assert.equal(result.rows[0].cells[status.id], '準備中')
  assert.equal(result.columns[1].role, undefined)
  assert.equal(data.rows[0].cells[status.id], '未着手')
})
test('removing a used choice and changing the title type never discards values', () => {
  const {data} = fixture()
  assert.throws(() => applySheetColumns(data, data.columns.map(c => c.role === 'status' ? {...c, options: ['進行中', '完了']} : c)), /ステータス.*1行目/)
  assert.throws(() => applySheetColumns(data, data.columns.map(c => c.role === 'title' ? {...c, type: 'number'} : c)))
})

test('supported conversions cover booleans, URL, UTC datetime and inferred choices', () => {
  for (const [value, type, expected] of [
    ['false', 'checkbox', false], ['-1.25e2', 'number', -125],
    ['https://example.com', 'url', 'https://example.com'],
    ['2026-11-29T12:00:00Z', 'datetime', '2026-11-29T12:00:00.000Z'],
    ['内容', 'select', '内容'],
  ] as const) {
    const {data, column} = fixture(value)
    const result = applySheetColumns(data, data.columns.map(c => c.id === column.id ? {...c, type, ...(type === 'select' ? {options: ['内容']} : {})} : c))
    assert.equal(result.rows[0].cells[column.id], expected)
  }
  const {data, column} = fixture(false)
  column.type = 'checkbox'
  assert.equal(applySheetColumns(data, data.columns.map(c => c.id === column.id ? {...c, type: 'text'} : c)).rows[0].cells[column.id], 'false')
  assert.throws(() => applySheetColumns(data, data.columns.map(c => c.id === column.id ? {...c, type: 'number'} : c)), /メモ.*1行目/)
})
test('type changes reuse cell validation for unsafe URLs, dates and retained template options', () => {
  for (const [value, type] of [['javascript:alert(1)', 'url'], ['2026-02-30T12:00:00Z', 'datetime']] as const) {
    const {data, column} = fixture(value)
    assert.throws(() => applySheetColumns(data, data.columns.map(c => c.id === column.id ? {...c, type} : c)), /メモ.*1行目/)
  }
  const {data} = fixture()
  const result = applySheetColumns(data, data.columns.map(c => c.role === 'status' ? {...c, options: [' 未着手 ', '進行中', '完了']} : c))
  assert.equal(result.columns[1].role, 'status')
})

test('inferred choices can rename a numeric source after converting it to a choice', () => {
  const {data, column} = fixture(12)
  column.type = 'number'
  const result = applySheetColumns(data, data.columns.map(c => c.id === column.id ? {...c, type: 'select', options: ['十二']} : c), {[column.id]: {'12': '十二'}})
  assert.equal(result.rows[0].cells[column.id], '十二')
  assert.equal(data.rows[0].cells[column.id], 12)
})


test('managed row reference columns keep URL validation during normal column conversion', () => {
  const {data, column} = fixture()
  data.columns.push({id: SHEET_LINK_COLUMNS.document, name: '関連Document', type: 'url'})
  data.rows[0].cells[SHEET_LINK_COLUMNS.document] = 'https://app.example/documents/2'
  const result = applySheetColumns(data, data.columns.map(c => c.id === column.id ? {...c, type: 'number'} : c))
  assert.equal(result.rows[0].cells[column.id], 12)
  assert.equal(result.rows[0].cells[SHEET_LINK_COLUMNS.document], 'https://app.example/documents/2')
  assert.throws(() => applySheetColumns(data, data.columns.map(c => c.id === SHEET_LINK_COLUMNS.document ? {...c, type: 'text'} : c)), /関連付け列/)
})
