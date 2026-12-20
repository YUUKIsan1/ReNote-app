/** Private Document sheet format. No formulas, HTML evaluation or network access. */
export const SHEET_LIMITS = { columns: 20, rows: 200, bytes: 512 * 1024, text: 4096, name: 60, options: 30 } as const;
export const SHEET_COLUMN_TYPES = ['text', 'number', 'datetime', 'select', 'checkbox', 'url'] as const;
export type SheetColumnType = (typeof SHEET_COLUMN_TYPES)[number];
export type SheetColumn = { id: string; name: string; type: SheetColumnType; role?: 'title' | 'status' | 'due'; options?: string[] };
export type SheetCell = string | number | boolean | null;
export type SheetRow = { id: string; cells: Record<string, SheetCell> };
export type SheetData = { version: 1; columns: SheetColumn[]; rows: SheetRow[] };
export type SavedSheet = { data: SheetData; revision: number };
export const SHEET_STATUSES = ['未着手', '進行中', '完了'] as const;
export class SheetInputError extends Error {}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const sheetIdValid = (value: unknown): value is string => typeof value === 'string' && UUID.test(value);
function invalid(message: string): never { throw new SheetInputError(message); }
function record(raw: unknown, keys?: string[]): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) invalid('シートの形式が無効です。');
  const value = raw as Record<string, unknown>;
  if (keys && Object.keys(value).some(key => !keys.includes(key))) invalid('未対応の項目が含まれています。');
  return value;
}
function label(raw: unknown, max: number): string {
  if (typeof raw !== 'string' || !raw.trim() || raw.length > max) invalid('列名・選択肢の文字数を確認してください。');
  return raw.trim();
}
function cell(raw: unknown, column: SheetColumn): SheetCell {
  if (raw === undefined || raw === null || raw === '') return null;
  if (column.type === 'number') { if (typeof raw !== 'number' || !Number.isFinite(raw)) invalid('数値の列には有限の数値を入力してください。'); return raw; }
  if (column.type === 'checkbox') { if (typeof raw !== 'boolean') invalid('チェックの値が無効です。'); return raw; }
  if (typeof raw !== 'string' || raw.length > SHEET_LIMITS.text) invalid('セルの文字数・型を確認してください。');
  if (column.role === 'title' && (!raw.trim() || raw.length > 200)) invalid('項目名は1〜200文字にしてください。');
  if (column.type === 'select' && !column.options!.includes(raw)) invalid('列に登録された選択肢を指定してください。');
  if (column.type === 'url') {
    let url: URL; try { url = new URL(raw); } catch { return invalid('URLはhttp(s)の完全なURLを入力してください。'); }
    if (!['https:', 'http:'].includes(url.protocol) || !url.hostname || url.username || url.password || raw.length > 2048) invalid('URLは認証情報を含まないhttp(s)にしてください。');
  }
  if (column.type === 'datetime') {
    const date = new Date(raw);
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(raw) || !Number.isFinite(date.getTime()) || date.toISOString().slice(0, 19) !== raw.slice(0, 19)) invalid('日時は有効なUTCのISO日時にしてください。');
    return date.toISOString();
  }
  return raw;
}
export function parseSheetData(raw: unknown): SheetData {
  const value = record(raw, ['version', 'columns', 'rows']);
  if (value.version !== 1 || !Array.isArray(value.columns) || !Array.isArray(value.rows)) invalid('シートの形式が無効です。');
  if (value.columns.length < 1 || value.columns.length > SHEET_LIMITS.columns || value.rows.length > SHEET_LIMITS.rows) invalid('シートは20列・200行以内にしてください。');
  const ids = new Set<string>(), roles = new Set<string>(), links = new Set<string>();
  const columns = value.columns.map((rawColumn, index): SheetColumn => {
    const c = record(rawColumn, ['id', 'name', 'type', 'role', 'options']);
    if (!sheetIdValid(c.id) || ids.has(c.id) || !SHEET_COLUMN_TYPES.some(type => type === c.type)) invalid('列のID・型が無効です。');
    if (Object.values(SHEET_LINK_COLUMNS).some(id => id === String(c.id).toLowerCase()) && (c.type !== 'url' || c.role !== undefined)) invalid('関連付け列はURL型で使用してください。');
    ids.add(c.id);
    const column: SheetColumn = { id: c.id, name: label(c.name, SHEET_LIMITS.name), type: c.type as SheetColumnType };
    const linkKind = sheetLinkKind(column);
    if (linkKind) { if (links.has(linkKind)) invalid("Document・Taskの関連付け列はそれぞれ1列だけです。"); links.add(linkKind); }
    if (c.role !== undefined) {
      if (typeof c.role !== 'string' || !['title', 'status', 'due'].includes(c.role) || roles.has(c.role)) invalid('列の役割が無効です。');
      roles.add(c.role); column.role = c.role as SheetColumn['role'];
    }
    if (index === 0 ? column.role !== 'title' || column.type !== 'text' : column.role === 'title') invalid('先頭列は項目名の文字列にしてください。');
    if (column.type === 'select') {
      if (!Array.isArray(c.options) || c.options.length < 1 || c.options.length > SHEET_LIMITS.options) invalid('選択肢は1〜30個にしてください。');
      column.options = c.options.map(option => label(option, SHEET_LIMITS.name));
      if (new Set(column.options).size !== column.options.length) invalid('選択肢が重複しています。');
    } else if (c.options !== undefined) invalid('選択肢を持てるのは選択肢列だけです。');
    if (column.role === 'status' && (column.type !== 'select' || JSON.stringify(column.options) !== JSON.stringify(SHEET_STATUSES))) invalid('ステータスは未着手・進行中・完了の3種類です。');
    if (column.role === 'due' && column.type !== 'datetime') invalid('期日列は日時にしてください。');
    return column;
  });
  const rowIds = new Set<string>();
  const rows = value.rows.map(rawRow => {
    const r = record(rawRow, ['id', 'cells']);
    if (!sheetIdValid(r.id) || rowIds.has(r.id)) invalid('行のIDが無効です。');
    rowIds.add(r.id);
    const values = record(r.cells);
    if (Object.keys(values).some(key => !ids.has(key))) invalid('存在しない列が指定されています。');
    const cells = Object.fromEntries(columns.map(c => [c.id, cell(values[c.id], c)]));
    if (!cells[columns[0].id]) invalid('項目名を入力してください。');
    return { id: r.id, cells };
  });
  const data: SheetData = { version: 1, columns, rows };
  if (new TextEncoder().encode(JSON.stringify(data)).length > SHEET_LIMITS.bytes) invalid('シートの容量が上限を超えています。行や本文を減らしてください。');
  return data;
}
export const SHEET_TEMPLATES = [
  { id: 'instagram', name: 'インスタ運用', description: '投稿タイトル・ステータス・期日・投稿URL・メモ' },
  { id: 'post-record', name: '投稿記録', description: '企画・指標・自己採点・所要時間・累計本数を記録（数値は手入力）' },
  { id: 'shot-list', name: 'ショットリスト', description: '項目名・ステータス・角度・距離・構図・メモ' },
  { id: 'stories', name: 'ストーリーズ記録', description: '項目名・ステータス・期日・話題・メモ' },
  { id: 'custom', name: 'カスタムシート', description: '項目名・ステータス・期日から始める' },
] as const;
export type SheetTemplateKind = typeof SHEET_TEMPLATES[number]['id'];
export function createSheetTemplate(kind: SheetTemplateKind): SheetData {
  const column = (name: string, type: SheetColumnType = 'text'): SheetColumn => ({ id: crypto.randomUUID(), name, type });
  const columns: SheetColumn[] = [
    { ...column(kind === 'instagram' || kind === 'post-record' ? '投稿タイトル' : '項目名'), role: 'title' },
    { ...column('ステータス', 'select'), role: 'status', options: [...SHEET_STATUSES] },
  ];
  if (kind !== 'shot-list') columns.push({ ...column('期日', 'datetime'), role: 'due' });
  if (kind === 'instagram' || kind === 'post-record') columns.push(column('投稿URL', 'url'), column('メモ'));
  if (kind === 'post-record') columns.push(column('企画'), column('指標'), column('自己採点', 'number'), column('所要時間', 'number'), column('累計本数', 'number'));
  if (kind === 'shot-list') columns.push(...['角度', '距離', '構図', 'メモ'].map(name => column(name)));
  if (kind === 'stories') columns.push(column('話題'), column('メモ'));
  return { version: 1, columns, rows: [] };
}
export function sheetSummary(data: SheetData) {
  const status = data.columns.find(c => c.role === 'status');
  if (!status) return { total: data.rows.length, todo: 0, inProgress: 0, done: 0 };
  let done = 0, inProgress = 0, todo = 0;
  for (const row of data.rows) { const value = row.cells[status.id]; if (value === '完了') done++; else if (value === '進行中') inProgress++; else todo++; }
  return { total: data.rows.length, todo, inProgress, done };
}
export function sheetMarkdown(data: SheetData): string {
  const escape = (value: SheetCell) => String(value ?? '').replace(/\\/g, '\\\\').replace(/[|`*_[\]<>]/g, char => `\\${char}`).replace(/[\r\n]+/g, ' / ');
  return [data.columns.map(c => escape(c.name)), data.columns.map(() => '---'), ...data.rows.map(row => data.columns.map(c => escape(row.cells[c.id])))].map(row => `| ${row.join(' | ')} |`).join('\n');
}

/** RFC 4180 CSV. Quote every field, retain line breaks and double quotes.
 * Prefix formula-looking text with an apostrophe for spreadsheet safety. */
export function sheetCsv(data: SheetData): string {
  const field = (value: SheetCell) => {
    let text = String(value ?? '');
    if (typeof value === 'string' && /^[\s\u0000-\u001f]*[=+@-]/.test(text)) text = "'" + text;
    return '"' + text.replace(/"/g, '""') + '"';
  };
  return [data.columns.map(c => field(c.name)), ...data.rows.map(row => data.columns.map(c => field(row.cells[c.id])))].map(row => row.join(',')).join('\r\n') + '\r\n';
}

// Reserved IDs use ordinary URL columns, so existing clients keep the v1 shape.
export const SHEET_LINK_COLUMNS = {
  document: 'c20b98f1-9cb5-4dfa-9160-d2908b42ce01',
  task: 'c20b98f1-9cb5-4dfa-9160-d2908b42ce02',
} as const;
export type SheetLinkKind = keyof typeof SHEET_LINK_COLUMNS;
export function sheetLinkKind(column: SheetColumn): SheetLinkKind | null {
  return (Object.keys(SHEET_LINK_COLUMNS) as SheetLinkKind[]).find(kind => SHEET_LINK_COLUMNS[kind] === column.id.toLowerCase()) ?? null;
}
export function sheetLinkId(value: SheetCell, kind: SheetLinkKind, origins: readonly string[]): string | null {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    const match = url.pathname.match(kind === 'document' ? /^\/documents\/([1-9][0-9]{0,18})$/ : /^\/tasks\/([1-9][0-9]{0,18})$/);
    return origins.includes(url.origin) && !url.username && !url.password && !url.search && !url.hash && match && BigInt(match[1]) <= BigInt('9223372036854775807') ? match[1] : null;
  } catch { return null; }
}
export function withSheetRowLinks(data: SheetData, rowId: string, documentId: string, taskId: string, origin: string): SheetData {
  const columns = [...data.columns];
  for (const kind of ['document', 'task'] as const) {
    if ((kind === 'document' ? documentId : taskId) && !columns.some(c => sheetLinkKind(c) === kind)) columns.push({ id: SHEET_LINK_COLUMNS[kind], name: kind === 'document' ? '関連ドキュメント' : '関連タスク', type: 'url' });
  }
  return parseSheetData({ ...data, columns, rows: data.rows.map(row => row.id !== rowId ? row : {
    ...row, cells: { ...row.cells, ...Object.fromEntries(columns.flatMap(c => {
      const kind = sheetLinkKind(c); if (!kind) return [];
      const id = kind === 'document' ? documentId : taskId;
      return [[c.id, id ? `${origin}/${kind === 'document' ? 'documents' : 'tasks'}/${id}` : null]];
    })) },
  }) });
}
