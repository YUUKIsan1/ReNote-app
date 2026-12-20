import type { PoolClient } from 'pg';
import { createHash } from 'node:crypto';
import { emitProductEvent } from './events.ts';
import { sheetLinkKind, sheetLinkId, type SheetData, type SheetColumn, parseSheetData, sheetIdValid, sheetMarkdown, SheetInputError, SHEET_LIMITS } from '../../shared/document-sheet.ts';
import { DocumentNotFoundError, DocumentValidationError, OwnedProjectNotFoundError, queryDocumentShow } from './documents.ts';
import { runIdempotentCreate, requestFingerprint } from './idempotency.ts';

type Client = Pick<PoolClient, 'query'>;
export class SheetUnavailableError extends Error { constructor() { super('スプシは準備中です。設定とSQLの準備後にもう一度お試しください。'); } }
export class SheetConflictError extends Error { constructor() { super('別の編集が保存されています。手元の内容を残して、最新の内容を確認してください。'); } }
const fail = (message: string): never => { throw new DocumentValidationError(message, { sheet: [message] }); };
const own = (v: unknown): Record<string, unknown> => { if (!v || typeof v !== 'object' || Array.isArray(v)) return fail('シートの形式が無効です。'); return v as Record<string, unknown>; };
function parse(raw: unknown) { try { return parseSheetData(raw); } catch(e) { if(e instanceof SheetInputError) return fail(e.message); throw e; } }
function id(raw: unknown): string { if(typeof raw!=='string' || !/^[1-9][0-9]{0,18}$/.test(raw) || BigInt(raw)>9223372036854775807n) throw new DocumentNotFoundError('invalid'); return raw; }
async function context(client: Client, userId: string) { await client.query("SELECT set_config('renote.sheet_user_id',$1,true)",[userId]); }
export async function documentSheetStorageReady(client: Client) {
 const r=await client.query(`SELECT to_regclass('public.document_sheets') IS NOT NULL AND EXISTS(SELECT 1 FROM pg_attribute WHERE attrelid=to_regclass('public.documents') AND attname='content_format' AND NOT attisdropped) AS ready`);
 return r.rows[0]?.ready===true;
}
async function requireStorage(client: Client) { if(!await documentSheetStorageReady(client)) throw new SheetUnavailableError(); }

// References contain URLs only. Check every managed reference inside the save transaction.
async function validateLinks(client: Client, userId: string, projectId: string | null, data: SheetData, origins: readonly string[]) {
 for (const kind of ['document','task'] as const) {
  const column=data.columns.find(c=>sheetLinkKind(c)===kind);if(!column)continue;
  const values=data.rows.map(r=>r.cells[column.id]).filter(v=>v!==null&&v!==undefined);
  if(!values.length)continue;
  if(!projectId)return fail('関連付けにはプロジェクトが必要です。');
  const ids=values.map(value=>sheetLinkId(value,kind,origins));
  if(ids.some(value=>!value))return fail('同じプロジェクトのドキュメント・タスクを選び直してください。');
  const unique=[...new Set(ids)];
  const result=await client.query(`SELECT id::text FROM ${kind==='document'?'documents':'tasks'} WHERE id=ANY($1::bigint[]) AND user_id=$2::bigint AND project_id=$3::bigint`,[unique,userId,projectId]);
  if(new Set(result.rows.map(r=>String(r.id))).size!==unique.length)return fail('削除済み、別のプロジェクト、またはアクセスできない関連付けがあります。関連付けを開いて選び直すか解除してください。');
 }
}

// One revision step shared by browser saves and Bot appends: data, receipt and the Markdown excerpt move together.
async function writeSheetRevision(client: Client,userId:string,documentId:string,data:SheetData,operation:string,fingerprint:string) {
 await client.query('UPDATE document_sheets SET data=$3::jsonb,revision=revision+1,last_operation_id=$4::uuid,last_fingerprint=$5,updated_at=clock_timestamp() WHERE document_id=$1::bigint AND user_id=$2::bigint',[documentId,userId,JSON.stringify(data),operation,fingerprint]);
 await client.query('UPDATE documents SET excerpt=$3,updated_at=NOW() WHERE id=$1::bigint AND user_id=$2::bigint',[documentId,userId,sheetMarkdown(data)]);
}

export async function readDocumentSheet(client: PoolClient,userId:string,documentId:string) {
 id(documentId);
 await client.query('BEGIN');
 try {
  await context(client,userId);await requireStorage(client);
  const doc=await queryDocumentShow(client,userId,documentId);
  if(doc.document.content_format!=='sheet') return fail('このドキュメントはスプシではありません。');
  const r=await client.query('SELECT data,revision FROM document_sheets WHERE document_id=$1::bigint AND user_id=$2::bigint',[documentId,userId]);
  if(!r.rows[0]) throw new DocumentNotFoundError(documentId);
  const result={...doc,sheet:{data:parse(r.rows[0].data),revision:Number(r.rows[0].revision)}};
  await client.query('COMMIT');return result;
 } catch(e) {await client.query('ROLLBACK');throw e;}
}

export async function createDocumentSheet(client:PoolClient,userId:string,raw:unknown,key:string,origins:readonly string[] = []) {
 const input=own(raw);
 if(Object.keys(input).some(k=>!['title','project_id','content_format','sheet'].includes(k)) || input.content_format!=='sheet' || typeof input.title!=='string' || !input.title.trim() || input.title.length>200 || !sheetIdValid(key)) return fail('タイトルと作成キー・シート形式を確認してください。');
 const data=parse(input.sheet),title=input.title.trim();
 const projectId=input.project_id==null || input.project_id===''?null:id(input.project_id);
 const response=await runIdempotentCreate(client,userId,{key,method:'POST',path:'/api/v1/documents',fingerprint:requestFingerprint({title,projectId,data})},async()=>{
  await context(client,userId);await requireStorage(client);
  if(projectId) {const p=await client.query('SELECT id FROM projects WHERE id=$1::bigint AND user_id=$2::bigint',[projectId,userId]);if(!p.rows[0]) throw new OwnedProjectNotFoundError(projectId);}
  await validateLinks(client,userId,projectId,data,origins);
  const r=await client.query(`INSERT INTO documents(user_id,title,document_type,document_kind,post_format,publication_status,content_format,excerpt,project_id,generated_at,created_at,updated_at)
   VALUES($1::bigint,$2,'draft','knowledge','article','draft','sheet',$3,$4::bigint,NOW(),NOW(),NOW()) RETURNING id::text`,[userId,title,sheetMarkdown(data),projectId]);
  const documentId=r.rows[0].id;
  await client.query('INSERT INTO document_sheets(document_id,user_id,data) VALUES($1::bigint,$2::bigint,$3::jsonb)',[documentId,userId,JSON.stringify(data)]);
  const doc=await queryDocumentShow(client,userId,documentId);
  return {status:201,body:JSON.stringify({...doc,sheet:{data,revision:0}}),events:[{name:'document_saved',properties:{document_id:documentId,save_kind:'content',...(projectId?{project_id:projectId}:{})}}]};
 });
 response.headers.set('cache-control','private, no-store');
 return response;
}

export async function updateDocumentSheet(client:PoolClient,userId:string,documentId:string,raw:unknown,origins:readonly string[] = []) {
 id(documentId);const input=own(raw);
 if(Object.keys(input).some(k=>!['sheet','sheet_revision','client_operation_id'].includes(k)) || typeof input.sheet_revision!=='number' || !Number.isSafeInteger(input.sheet_revision) || input.sheet_revision<0 || !sheetIdValid(input.client_operation_id)) return fail('保存キー・リビジョン・シート形式を確認してください。');
 const data=parse(input.sheet),revision=input.sheet_revision,operation=input.client_operation_id.toLowerCase();
 const fingerprint=createHash('sha256').update(JSON.stringify({data,revision})).digest('hex');
 await client.query('BEGIN');
 try {
  await context(client,userId);await requireStorage(client);
  const d=await client.query("SELECT id,project_id::text FROM documents WHERE id=$1::bigint AND user_id=$2::bigint AND content_format='sheet' FOR UPDATE",[documentId,userId]);
  if(!d.rows[0]) throw new DocumentNotFoundError(documentId);
  const r=await client.query('SELECT data,revision,last_operation_id::text,last_fingerprint FROM document_sheets WHERE document_id=$1::bigint AND user_id=$2::bigint FOR UPDATE',[documentId,userId]);
  const current=r.rows[0];if(!current) throw new DocumentNotFoundError(documentId);
  const replay=current.last_operation_id===operation;
  if(replay?current.last_fingerprint!==fingerprint:Number(current.revision)!==revision) throw new SheetConflictError();
  if(!replay) {
   await validateLinks(client,userId,d.rows[0].project_id ?? null,data,origins);
   await writeSheetRevision(client,userId,documentId,data,operation,fingerprint);
  }
  const doc=await queryDocumentShow(client,userId,documentId);
  const result={...doc,sheet:{data:replay?parse(current.data):data,revision:replay?Number(current.revision):revision+1},replayed:replay};
  await client.query('COMMIT');
  if(!replay) await emitProductEvent(client,userId,'document_saved',{document_id:documentId,save_kind:'content'});
  return result;
 } catch(e) {await client.query('ROLLBACK');throw e;}
}

/** Bot append. Column metadata and revision only, never cell values. Caller owns the transaction. */
export async function readDocumentSheetShape(client: Client,userId:string,documentId:string): Promise<{revision:number;row_count:number;columns:SheetColumn[]}|null> {
 await context(client,userId);
 if(!await documentSheetStorageReady(client)) return null;
 const r=await client.query(`SELECT s.data,s.revision FROM document_sheets s JOIN documents d ON d.id=s.document_id AND d.user_id=s.user_id
  WHERE s.document_id=$1::bigint AND s.user_id=$2::bigint AND d.content_format='sheet'`,[documentId,userId]);
 if(!r.rows[0]) return null;
 let data:SheetData;
 try { data=parseSheetData(r.rows[0].data); }
 catch(error) { if(error instanceof SheetInputError) return null; throw error; }
 return {revision:Number(r.rows[0].revision),row_count:data.rows.length,columns:data.columns};
}

/**
 * Bot append_sheet_rows. Caller owns the transaction (Bot grant + SAVEPOINT); never BEGIN/COMMIT here.
 * Reuses the browser save's parser (column IDs, types, URL rules, size), reference checks and excerpt regeneration.
 * Owner's draft sheet only, in an owner Project when filed. Existing rows are never changed or reordered.
 */
export async function appendDocumentSheetRows(client: Client,userId:string,documentId:string,
 input:{expectedRevision:number;rows:Record<string,unknown>[];operationId:string;fingerprint:string},origins: readonly string[] = []) {
 id(documentId);
 await context(client,userId);await requireStorage(client);
 const d=await client.query(`SELECT d.id,d.project_id::text FROM documents d WHERE d.id=$1::bigint AND d.user_id=$2::bigint
  AND d.content_format='sheet' AND d.publication_status='draft'
  AND (d.project_id IS NULL OR EXISTS(SELECT 1 FROM projects p WHERE p.id=d.project_id AND p.user_id=$2::bigint)) FOR UPDATE OF d`,[documentId,userId]);
 if(!d.rows[0]) throw new DocumentNotFoundError(documentId);
 const r=await client.query('SELECT data,revision FROM document_sheets WHERE document_id=$1::bigint AND user_id=$2::bigint FOR UPDATE',[documentId,userId]);
 const current=r.rows[0];if(!current) throw new DocumentNotFoundError(documentId);
 if(Number(current.revision)!==input.expectedRevision) throw new SheetConflictError();
 const before=parse(current.data);
 // Reject instead of trimming: the Bot must never drop the owner's rows to make room.
 if(before.rows.length+input.rows.length>SHEET_LIMITS.rows) return fail('シートは20列・200行以内にしてください。');
 const data=parse({...before,rows:[...before.rows,...input.rows.map(cells=>({id:crypto.randomUUID(),cells}))]});
 await validateLinks(client,userId,d.rows[0].project_id ?? null,data,origins);
 await writeSheetRevision(client,userId,documentId,data,input.operationId,input.fingerprint);
 return {revision:Number(current.revision)+1,appended:input.rows.length,projectId:(d.rows[0].project_id ?? null) as string|null};
}
