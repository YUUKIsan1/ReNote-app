import { bytes, reserveUsage, requestNotice, replayNotice, type UsageEnv } from "./ai-usage.ts";
import { attachChecks, recordChecks } from "./draft-quality.ts";
import type { DraftCheck } from "../../shared/draft-quality.ts";
import { botVisibility } from "./bot-visibility.ts";
import { z } from "zod";
import { MAX_REFERENCE_DOCUMENTS, inspectReferenceLines, referenceLine, type InstructionReference } from "../../shared/bot-references.ts";
import { appendOvernightNote, LEGACY_OVERNIGHT_INSTRUCTION, OVERNIGHT_INSTRUCTION } from "../../shared/bot-overnight.ts";
import type { PoolClient } from "pg";
import { AuthenticationError } from "./auth.ts";
import { accountContext } from "./bot-connections.ts";
import { WAKE_STALE_AFTER_SQL } from "./bot-request-wake.ts";
import { requestFingerprint } from "./idempotency.ts";
import type { AuthenticatedSession, BotSession } from "./types.ts";
import { botDeadlineWindow, type BotDeadlinePolicy } from "./bot-request-deadlines.ts";

type Client = Pick<PoolClient, "query">;
const id = z.string().regex(/^[1-9][0-9]{0,18}$/).refine(v => /^[1-9][0-9]{0,18}$/.test(v) && BigInt(v) <= 9223372036854775807n);
const uuid = z.uuid().transform(v => v.toLowerCase());
const version = z.string().regex(/^[0-9]{1,10}:\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/);
export const ASSIGNEE_SLOTS = ["grok", "reno", "cos", "muse"] as const;
export const ASSIGNEE_LABELS: Record<(typeof ASSIGNEE_SLOTS)[number], string> = {
  grok: "Grok Bot",
  reno: "レノ",
  cos: "CoS",
  muse: "Muse",
};
export function botRequestAssigneesEnabled(env: { BOT_REQUEST_ASSIGNEES_ENABLED?: string }): boolean {
  return env.BOT_REQUEST_ASSIGNEES_ENABLED === "true";
}
export function botRequestMuseEnabled(env: { BOT_REQUEST_MUSE_ENABLED?: string }): boolean {
  return env.BOT_REQUEST_MUSE_ENABLED === "true";
}
const assigneeSlot = z.enum(ASSIGNEE_SLOTS);
const requestFields = {
  client_operation_id: uuid,
  connection_id: uuid,
  source_kind: z.enum(["task", "document"]),
  source_id: id,
  expected_source_version: version,
  operation: z.enum(["create_document_draft", "set_task_status"]),
  instruction: z.string().trim().min(1).max(4096).refine(v => new TextEncoder().encode(v).length <= 4096),
  reference_document_ids: z.array(id).max(MAX_REFERENCE_DOCUMENTS)
    .refine(ids => new Set(ids).size === ids.length).optional(),
  include_source_text: z.boolean().default(false),
  include_task_body: z.boolean().optional(),
  target_status: z.enum(["pending", "in_progress"]).optional(),
};
const requestRules = (value: { operation: string; source_kind: string; target_status?: string; include_source_text?: boolean; include_task_body?: boolean }) =>
  (!value.include_task_body || (value.source_kind === "task" && value.include_source_text === true)) &&
  (value.operation === "set_task_status"
    ? value.source_kind === "task" && value.target_status !== undefined
    : value.target_status === undefined);
export const botRequestCreateSchema = z.strictObject(requestFields).refine(requestRules);
export const assignedBotRequestCreateSchema = z.strictObject({ ...requestFields, assignee_slot: assigneeSlot }).refine(requestRules);
const { connection_id: _destination, include_task_body: _taskBody, reference_document_ids: _references, ...mcpRequestFields } = requestFields;
export const mcpBotRequestCreateSchema = z.strictObject({ ...mcpRequestFields, include_source_text: z.literal(false).default(false), assignee_slot: z.literal("muse") }).refine(requestRules);
export function botRequestConversationsEnabled(env: { BOT_REQUEST_CONVERSATIONS_ENABLED?: string }): boolean {
  return env.BOT_REQUEST_CONVERSATIONS_ENABLED === "true";
}
const conversationFields = {
  expand_source_attachment: z.literal(true).optional(),
  request_mode: z.enum(["deadline", "immediate"]).optional(),
  due_at: z.iso.datetime({ offset: true }).transform(value => new Date(value).toISOString()).optional(),
  reply_to_request_id: uuid.optional(),
};
const conversationRules = (value: { request_mode?: string; due_at?: string; reply_to_request_id?: string }) =>
  (value.request_mode === "deadline" ? value.due_at !== undefined : value.due_at === undefined) &&
  (!value.reply_to_request_id || value.request_mode !== undefined);
export const conversationBotRequestCreateSchema = z.strictObject({ ...requestFields, ...conversationFields }).refine(requestRules).refine(conversationRules);
export const assignedConversationBotRequestCreateSchema = z.strictObject({ ...requestFields, ...conversationFields, assignee_slot: assigneeSlot }).refine(requestRules).refine(conversationRules);

/** 朝までに. Both switches must be exactly "true"; overnight reuses the conversation columns. */
export function botRequestOvernightEnabled(env: { BOT_REQUEST_OVERNIGHT_ENABLED?: string; BOT_REQUEST_CONVERSATIONS_ENABLED?: string }): boolean {
  return env.BOT_REQUEST_OVERNIGHT_ENABLED === "true" && botRequestConversationsEnabled(env);
}
export const OVERNIGHT_QUEUE_LIMIT = 10;
export const OVERNIGHT_NOTE_MAX_CHARS = 500;
export { OVERNIGHT_INSTRUCTION };
function overnightFingerprintInstruction(note?: string): string {
  return appendOvernightNote(LEGACY_OVERNIGHT_INSTRUCTION, note);
}

export function overnightInstruction(note?: string): string {
  return appendOvernightNote(OVERNIGHT_INSTRUCTION, note);
}
const DAY_MS = 86_400_000;
/** Next 07:00 JST (22:00 UTC); when that is under 4 hours away, 07:00 JST of the following day. */
export function overnightDueAt(now: number): string {
  const today = new Date(now);
  let due = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate(), 22, 0, 0, 0);
  if (due <= now) due += DAY_MS;
  if (due - now < 4 * 3_600_000) due += DAY_MS;
  return new Date(due).toISOString();
}
const overnightNote = z.string().trim().max(2000).refine(v => Array.from(v).length <= OVERNIGHT_NOTE_MAX_CHARS);
const { instruction: _instruction, operation: _operation, target_status: _targetStatus, ...overnightRequestFields } = requestFields;
const overnightFields = {
  ...overnightRequestFields,
  operation: z.literal("create_document_draft"),
  request_mode: z.literal("overnight"),
  overnight_note: overnightNote.optional(),
  expand_source_attachment: z.literal(true).optional(),
  reply_to_request_id: uuid.optional(),
};
const overnightRules = (value: { source_kind: string; include_source_text?: boolean; include_task_body?: boolean }) =>
  !value.include_task_body || (value.source_kind === "task" && value.include_source_text === true);
export const overnightBotRequestCreateSchema = z.strictObject(overnightFields).refine(overnightRules);
export const assignedOvernightBotRequestCreateSchema = z.strictObject({ ...overnightFields, assignee_slot: assigneeSlot }).refine(overnightRules);
export type OwnerRequestInput = z.infer<typeof botRequestCreateSchema> & { expand_source_attachment?: boolean; assignee_slot?: (typeof ASSIGNEE_SLOTS)[number]; request_mode?: "deadline" | "immediate" | "overnight"; due_at?: string; reply_to_request_id?: string; overnight_note?: string };

type RequestErrorCode = "reference_ambiguous" | "reference_unavailable" | "target_unavailable" | "version_conflict" | "request_id_conflict" | "pending_request_exists" | "request_limit" | "request_not_pending" | "snapshot_too_large" | "status_not_allowed" | "assignee_unconfigured" | "assignee_conflict" | "assignee_pending" | "invalid_deadline" | "reply_unavailable" | "notification_unavailable" | "overnight_unavailable" | "overnight_not_ready" | "overnight_queue_full";
export class BotRequestError extends Error {
  readonly code: RequestErrorCode;
  readonly sourceHref: string | null;
  readonly minDueAt: string | undefined;
  constructor(code: RequestErrorCode, sourceHref?: string | null, minDueAt?: string) {
    super(code);
    this.code = code;
    this.sourceHref = sourceHref && /^\/(?:tasks|documents)\/[1-9][0-9]{0,18}$/.test(sourceHref) ? sourceHref : null;
    this.minDueAt = minDueAt && Number.isFinite(Date.parse(minDueAt)) ? new Date(minDueAt).toISOString() : undefined;
  }
}
function pendingSourceHref(row: { source_kind?: string; source_id?: string }): string | null {
  const href = row.source_kind === "task" ? `/tasks/${row.source_id}` : row.source_kind === "document" ? `/documents/${row.source_id}` : "";
  return new BotRequestError("pending_request_exists", href).sourceHref;
}
export type BotRequestSummary = {
  draft_check?: DraftCheck;
  source_attachment?: "none"|"title"|"body";
  id: string; source_kind: "task" | "document"; source_id: string;
  operation: "create_document_draft" | "set_task_status"; state: "pending" | "completed" | "cancelled" | "expired";
  target_status: string | null; created_at: Date; expires_at: Date;
};
export type SavedBotRequest = BotRequestSummary & { usage_limited?:true; usage_deferred?:true; usage_day?:string; replayed: boolean; request_mode?: string; due_at?: Date | string | null };
const SUMMARY = "id::text,source_kind,coalesce(source_task_id,source_document_id)::text AS source_id,operation,state,target_status,created_at,expires_at";
const stamp = `'YYYY-MM-DD"T"HH24:MI:SS.US'`;

// Only fields saved on the selected Task row; never follow Memo/Document links.
function sourceBodySql(kind: "task" | "document", includeTaskBody = true): string {
  return kind === "document" ? "s.excerpt" : !includeTaskBody ? "NULL::text" : `nullif(concat_ws(E'\\n\\n',
    CASE WHEN s.objective<>'' THEN E'目的\\n'||s.objective END,
    CASE WHEN s.description<>'' THEN E'判断・問題・成果\\n'||s.description END,
    CASE WHEN s.source_memo_text<>'' THEN E'説明\\n'||s.source_memo_text END), '')`;
}
function attachmentBytesSql(kind: "task" | "document", includeTaskBody = true): string {
  return kind === "document" ? "octet_length(s.title)+2+octet_length(coalesce(s.excerpt,''))"
    : `octet_length(s.title)+coalesce(2+octet_length(${sourceBodySql(kind, includeTaskBody)}),0)`;
}

/** Browser repository. HTTP mounting stays behind BOT_REQUESTS_UI_ENABLED. */
export async function browser<T>(client: Client, session: AuthenticatedSession, write: boolean, fn: (userId: string) => Promise<T>) {
  if (session.kind !== "browser") throw new AuthenticationError("Unauthorized");
  await client.query("BEGIN");
  try {
    await client.query("SET LOCAL statement_timeout='2000ms'; SET LOCAL lock_timeout='2000ms'");
    const userId = await accountContext(client, session.subject.toLowerCase(), !write);
    await client.query("SELECT set_config('renote.bot_request_actor','browser',true)");
    const result = await fn(userId);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

// Use the same owner and visibility rules at selection and delivery. Only the browser
// can select references, and typed or copied links can never grant access.
const visibleReference = `d.user_id=$1::bigint AND NOT d.protection_enabled AND d.closed_at IS NULL
  AND d.content_format='page' AND (d.project_id IS NULL OR EXISTS (
    SELECT 1 FROM projects p WHERE p.id=d.project_id AND p.user_id=d.user_id))`;

async function requestStorage(client: Client) {
  const result = await client.query(`SELECT
    count(*) FILTER (WHERE attname IN ('request_mode','due_at','conversation_id','reply_to_request_id'))=4 AS ready,
    count(*) FILTER (WHERE attname='reference_document_ids')=1 AS references_ready
    FROM pg_attribute WHERE attrelid=to_regclass('public.bot_requests') AND attnum>0 AND NOT attisdropped`);
  return result.rows[0];
}

export async function createBrowserBotRequest(client: Client, session: AuthenticatedSession, raw: unknown, options?: { usage?: UsageEnv; assignees?: boolean; muse?: boolean; conversations?: boolean; overnight?: boolean; canNotify?: (connectionId: string) => boolean; deadlinePolicy?: BotDeadlinePolicy }): Promise<SavedBotRequest> {
  const record = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  // A screen saved before the selector omits the slot. Keep that request connection-scoped.
  const assigned = options?.assignees === true && Object.hasOwn(record, "assignee_slot");
  if (record.request_mode === "overnight") return createBrowserOvernightRequest(client, session, raw, assigned, options);
  const schema = options?.conversations
    ? assigned ? assignedConversationBotRequestCreateSchema : conversationBotRequestCreateSchema
    : assigned ? assignedBotRequestCreateSchema : botRequestCreateSchema;
  const input: OwnerRequestInput = schema.parse(raw);
  const assignee = assigned ? input.assignee_slot ?? null : null;
  if (assignee === "muse" && options?.muse !== true) throw new BotRequestError("assignee_unconfigured");
  return browser(client, session, true, async userId => {
    const conversations = options?.conversations === true && await conversationStorageReady(client);
    // Do not silently turn an explicit deadline/immediate/reply into standard.
    const compatibleInput = !conversations && options?.conversations
      ? (assigned ? assignedBotRequestCreateSchema : botRequestCreateSchema).parse(raw) : input;
    return saveOwnerBotRequest(client, { userId, subject: session.subject, usage: options?.usage }, compatibleInput, assignee, null, conversations,
      options?.canNotify?.(input.connection_id) === true, options?.deadlinePolicy);
  });
}

async function createBrowserOvernightRequest(client: Client, session: AuthenticatedSession, raw: unknown, assigned: boolean,
  options?: { usage?: UsageEnv; muse?: boolean; conversations?: boolean; overnight?: boolean; canNotify?: (connectionId: string) => boolean }): Promise<SavedBotRequest> {
  // Never fall back to standard: a switched-off overnight request is refused.
  if (options?.overnight !== true || options?.conversations !== true) throw new BotRequestError("overnight_unavailable");
  const parsed = (assigned ? assignedOvernightBotRequestCreateSchema : overnightBotRequestCreateSchema).parse(raw);
  const { overnight_note: note, ...rest } = parsed;
  const input: OwnerRequestInput = { ...rest, instruction: overnightInstruction(note || undefined), ...(note ? { overnight_note: note } : {}) };
  if (new TextEncoder().encode(input.instruction).length > 4096) throw new BotRequestError("snapshot_too_large");
  const assignee = assigned ? input.assignee_slot ?? null : null;
  if (assignee === "muse" && options?.muse !== true) throw new BotRequestError("assignee_unconfigured");
  return browser(client, session, true, async userId => {
    if (!await conversationStorageReady(client) || !await overnightStorageReady(client)) throw new BotRequestError("overnight_not_ready");
    return saveOwnerBotRequest(client, { userId, subject: session.subject, usage: options?.usage }, input, assignee, null, true,
      options?.canNotify?.(input.connection_id) === true);
  });
}

/** SQL is applied: overnight timing CHECK and the pending index that skips overnight rows. */
export async function overnightStorageReady(client: Client): Promise<boolean> {
  const result = await client.query(`SELECT
    EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid=to_regclass('public.bot_requests') AND conname='bot_requests_timing_check'
      AND position('overnight' IN pg_get_constraintdef(oid))>0)
    AND EXISTS(SELECT 1 FROM pg_index i WHERE i.indexrelid=to_regclass('public.bot_requests_pending_connection_idx')
      AND position('overnight' IN pg_get_expr(i.indpred,i.indrelid))>0) AS ready`);
  return result.rows[0]?.ready === true;
}

/** Owner-only counts of pending overnight requests per connection, for 今夜 n/10. */
export function readBrowserOvernightQueue(client: Client, session: AuthenticatedSession) {
  return browser(client, session, false, async userId => {
    if (!await conversationStorageReady(client) || !await overnightStorageReady(client)) return { ready: false, limit: OVERNIGHT_QUEUE_LIMIT, queues: [] };
    const visible = await botVisibility(client);
    const result = await client.query(`SELECT connection_id::text, count(*)::int AS pending FROM bot_requests
      WHERE user_id=$1::bigint AND state='pending' AND request_mode='overnight' AND expires_at>clock_timestamp()
      ${visible.request("bot_requests")}
      GROUP BY connection_id ORDER BY connection_id`, [userId]);
    return { ready: true, limit: OVERNIGHT_QUEUE_LIMIT, queues: result.rows as { connection_id: string; pending: number }[] };
  });
}

/** Already inside useBotConnection's transaction with an exclusive owner lock. */
export async function createMcpBotRequest(client: Client, session: BotSession, raw: unknown, usage?:UsageEnv): Promise<SavedBotRequest> {
  const input = mcpBotRequestCreateSchema.parse(raw);
  if (session.kind !== "bot" || !session.scopes.includes("bot_requests:create") ||
      !session.scopes.includes(input.source_kind === "task" ? "tasks:read" : "documents:read"))
    throw new AuthenticationError("Unauthorized");
  // The owner lock also serializes browser route changes. FOR SHARE would
  // require route UPDATE RLS, which intentionally remains browser-only.
  const route = await client.query(
    "SELECT connection_id::text FROM bot_assignee_routes WHERE user_id=$1::bigint AND slot='muse'",
    [session.userId],
  );
  const destination = route.rows[0]?.connection_id;
  if (!destination) throw new BotRequestError("assignee_unconfigured");
  if (destination === session.connectionId) throw new BotRequestError("target_unavailable");
  return saveOwnerBotRequest(client, { userId: session.userId, subject: session.subject, usage },
    { ...input, connection_id: destination }, "muse", session.connectionId);
}

export async function saveOwnerBotRequest(client: Client, owner: { userId: string; subject: string; usage?: UsageEnv }, input: OwnerRequestInput,
  assignee: (typeof ASSIGNEE_SLOTS)[number] | null, requester: string | null = null, conversations = false, canNotify = false, deadlinePolicy?: BotDeadlinePolicy): Promise<SavedBotRequest> {
  const started=Date.now();
  const summary = SUMMARY + (conversations ? ",request_mode,due_at,coalesce(conversation_id,id)::text AS conversation_id,reply_to_request_id::text" : "");
  const { userId } = owner;
    if (assignee) {
      let route: { rows: { connection_id: string }[] };
      try {
        route = await client.query(
          `SELECT connection_id::text FROM bot_assignee_routes WHERE user_id=$1::bigint AND slot=$2${requester ? "" : " FOR SHARE"}`,
          [userId, assignee],
        );
      } catch (error) {
        if ((error as { code?: string }).code === "42P01") throw new BotRequestError("assignee_unconfigured");
        throw error;
      }
      if (route.rows[0]?.connection_id !== input.connection_id) throw new BotRequestError("assignee_unconfigured");
    }
    // Account lock serializes owner caps, duplicate POSTs, cancellation and revocation.
    const connection = await client.query(
      `SELECT id FROM bot_connections WHERE id=$1::uuid AND user_id=$2::bigint
       AND supabase_subject=$3::uuid AND revoked_at IS NULL AND expires_at>clock_timestamp()
       AND scopes @> ARRAY['bot_requests:read',$4]::text[] FOR SHARE`,
      [input.connection_id,userId,owner.subject,input.operation === "set_task_status" ? "tasks:status:update" : "documents:draft:create"],
    );
    if (!connection.rows[0]) throw new BotRequestError("target_unavailable");
    // A review can also be scheduled overnight. Its user-authored redo must be hashed verbatim.
    const generatedPack = input.request_mode === "overnight" && input.instruction === overnightInstruction(input.overnight_note);
    const fingerprintInput = generatedPack
      ? { ...input, instruction: overnightFingerprintInstruction(input.overnight_note) }
      : input;
    const fingerprint = requestFingerprint(requester ? { ...fingerprintInput, requester_connection_id: requester } : fingerprintInput);
    const senderFilter = requester ? " AND requester_connection_id=$3::uuid" : "";
    const previous = await client.query(
      `SELECT ${summary},fingerprint FROM bot_requests WHERE user_id=$1::bigint AND client_operation_id=$2::uuid${senderFilter}`,
      [userId,input.client_operation_id, ...(requester ? [requester] : [])],
    );
    if (previous.rows[0] && previous.rows[0].fingerprint !== fingerprint) throw new BotRequestError("request_id_conflict");
    // Project-before-source lock order matches Project deletion and existing Bot writes.
    const visible = await botVisibility(client);
    const table = input.source_kind === "task" ? "tasks" : "documents";
    const before = await client.query(`SELECT project_id::text FROM ${table} WHERE id=$1::bigint AND user_id=$2::bigint`, [input.source_id,userId]);
    if (!before.rows[0]) throw new BotRequestError("target_unavailable");
    const projectId = before.rows[0].project_id;
    if (projectId) {
      const project = await client.query("SELECT id FROM projects WHERE id=$1::bigint AND user_id=$2::bigint FOR SHARE", [projectId,userId]);
      if (!project.rows[0]) throw new BotRequestError("target_unavailable");
    }
    // Recheck the parent server-side as older clients defaulted to full text.
    // Keep the original fingerprint for an idempotent retry.
    const requestId = crypto.randomUUID();
    let conversationId = requestId;
    if (!previous.rows[0] && conversations && input.reply_to_request_id) {
      const parent = await client.query(`SELECT coalesce(r.conversation_id,r.id)::text AS conversation_id,
          ${visible.attachment} AS attachment FROM bot_requests r
        WHERE r.id=$1::uuid AND r.user_id=$2::bigint AND r.supabase_subject=$3::uuid AND r.connection_id=$4::uuid
          AND r.source_kind=$5 AND coalesce(r.source_task_id,r.source_document_id)=$6::bigint
          AND r.project_id IS NOT DISTINCT FROM $7::bigint AND r.operation=$8 AND r.state='completed'`,
        [input.reply_to_request_id,userId,owner.subject,input.connection_id,input.source_kind,input.source_id,projectId,input.operation]);
      if (!parent.rows[0]) throw new BotRequestError("reply_unavailable");
      const {attachment,conversation_id} = parent.rows[0];
      conversationId = conversation_id;
      if (!input.expand_source_attachment) {
        input = {...input,include_source_text:input.include_source_text && (attachment==="title" || attachment==="body"),
          include_task_body:attachment==="body" && input.include_task_body===true};
      }
    }
    const source = await client.query(
      `SELECT CASE WHEN octet_length(s.title)<=16384 THEN s.title END AS title,
       CASE WHEN $4::boolean AND ${attachmentBytesSql(input.source_kind, input.include_task_body === true)}<=16384 THEN ${sourceBodySql(input.source_kind, input.include_task_body === true)} END AS excerpt,
       ${attachmentBytesSql(input.source_kind, input.include_task_body === true)} AS snapshot_bytes,
       ${input.source_kind === "task" ? "s.status" : "s.publication_status AS status"},
       s.xmin::text||':'||to_char(s.updated_at,${stamp})||'Z' AS version
       FROM ${table} s WHERE s.id=$1::bigint AND s.user_id=$2::bigint
       AND ${visible.source(input.source_kind)}
       AND s.project_id IS NOT DISTINCT FROM $3::bigint FOR SHARE`, [input.source_id,userId,projectId,input.include_source_text],
    );
    if (!source.rows[0]) throw new BotRequestError("target_unavailable");
    if (previous.rows[0]) {
      const { fingerprint: _fingerprint, ...summary } = previous.rows[0];
      return { ...summary, ...await replayNotice(client,owner.usage,userId), replayed: true } as SavedBotRequest; // Replay remains valid after later edits; no second request.
    }
    const references = input.reference_document_ids ?? [];
    if (references.length) {
      if (requester || (input.source_kind === "document" && references.includes(input.source_id)) ||
          !(await requestStorage(client))?.references_ready) throw new BotRequestError("reference_unavailable");
      const checked = await client.query(
        `SELECT d.id FROM documents d WHERE ${visibleReference} AND ${visible.document("d")} AND d.id=ANY($2::bigint[]) ORDER BY d.id FOR SHARE OF d`,
        [userId, references],
      );
      if (checked.rows.length !== references.length) throw new BotRequestError("reference_unavailable");
    }
    const { text: instruction, needsEdit } = inspectReferenceLines(input.instruction);
    if (needsEdit) throw new BotRequestError("reference_ambiguous");
    if (!instruction) throw new BotRequestError("reference_unavailable");
    const row = source.rows[0];
    if (row.version !== input.expected_source_version) throw new BotRequestError("version_conflict");
    if (input.operation === "set_task_status" && !["pending","in_progress"].includes(row.status)) throw new BotRequestError("status_not_allowed");
    if (input.include_source_text && Number(row.snapshot_bytes)>16384) throw new BotRequestError("snapshot_too_large");
    const snapshot = input.include_source_text ? [row.title,row.excerpt].filter(v => v != null).join("\n\n") : null;
    if (snapshot !== null && new TextEncoder().encode(snapshot).length > 16384) throw new BotRequestError("snapshot_too_large");
    // Same transaction as the insert. Selecting expired rows out of the count would leave the unique index occupied.
    let capacityAvailable = true;
    if (requester) {
      // The narrow DB helper expires due rows and checks the owner cap without
      // disclosing other connections' requests to a sending Bot.
      const prepared = await client.query("SELECT public.prepare_bot_request_creation() AS capacity_available");
      capacityAvailable = prepared.rows[0]?.capacity_available === true;
    } else await expireDueRequests(client, userId);
    // Overnight rows () never occupy the one-per-connection slot. With conversations off the
    // mode is not read, so any pending row blocks (stricter than the index, never looser).
    const modeStored = conversations;
    const overnight = input.request_mode === "overnight";
    const pending = await client.query(
      `SELECT connection_id::text, source_kind, coalesce(source_task_id,source_document_id)::text AS source_id,
         ${modeStored ? "request_mode AS pending_mode" : "NULL::text AS pending_mode"}
       FROM bot_requests WHERE user_id=$1::bigint AND state='pending' ${visible.request('bot_requests')}`,
      [userId],
    );
    const sameConnection = pending.rows.filter(r => r.connection_id === input.connection_id);
    const blocking = overnight ? undefined : sameConnection.find(r => r.pending_mode !== "overnight");
    if (blocking) throw new BotRequestError("pending_request_exists", pendingSourceHref(blocking));
    if (!capacityAvailable || pending.rows.length >= 100) throw new BotRequestError("request_limit");
    if (overnight && sameConnection.filter(r => r.pending_mode === "overnight").length >= OVERNIGHT_QUEUE_LIMIT) throw new BotRequestError("overnight_queue_full");
    if (conversations && input.request_mode === "immediate" && !canNotify) throw new BotRequestError("notification_unavailable");
    let minimumDueAt: string | undefined;
    // The client never chooses an overnight due time.
    const dueAt = overnight ? overnightDueAt(Date.now()) : input.due_at ?? null;
    if (conversations && !overnight && input.due_at) {
      const now = Date.now(), due = Date.parse(input.due_at);
      const window = botDeadlineWindow(canNotify, deadlinePolicy, now);
      minimumDueAt = window.min_due_at;
      if (!(due > now && due >= Date.parse(window.min_due_at) && due <= Date.parse(window.max_due_at))) throw new BotRequestError("invalid_deadline", null, window.min_due_at);
    }
    const extraStart = 17 + (assignee ? 1 : 0) + (requester ? 1 : 0);
    const attach = references.length > 0;
    let extraColumns = conversations ? ",request_mode,due_at,conversation_id,reply_to_request_id" : "";
    let extraValues = conversations ? `,$${extraStart},$${extraStart + 1}::timestamptz,$${extraStart + 2}::uuid,$${extraStart + 3}::uuid` : "";
    if (visible.storesAttachment) {
      extraColumns += ",source_attachment";
      extraValues += snapshot===null ? ",'none'" : input.source_kind==="document" || row.excerpt ? ",'body'" : ",'title'";
    }
    if (visible.tracked && input.operation === "create_document_draft") {
      extraColumns += ",context_delivery_tracked";
      extraValues += ",true";
    }
    if (attach) {
      extraColumns += ",reference_document_ids";
      extraValues += `,$${extraStart + (conversations ? 4 : 0)}::bigint[]`;
    }
    await client.query("SAVEPOINT bot_request_insert");
    try {
      const result = await client.query(
        assignee
          ? `INSERT INTO bot_requests (id,user_id,supabase_subject,connection_id,client_operation_id,fingerprint,
         source_kind,source_task_id,source_document_id,project_id,source_version,operation,instruction,source_snapshot,target_status,write_request_id,assignee_slot${requester ? ",requester_connection_id" : ""}${extraColumns})
         VALUES ($1::uuid,$2::bigint,$3::uuid,$4::uuid,$5::uuid,$6,$7,$8::bigint,$9::bigint,$10::bigint,$11,$12,$13,$14,$15,$16::uuid,$17${requester ? ",$18::uuid" : ""}${extraValues})
         RETURNING ${summary}`
          : `INSERT INTO bot_requests (id,user_id,supabase_subject,connection_id,client_operation_id,fingerprint,
         source_kind,source_task_id,source_document_id,project_id,source_version,operation,instruction,source_snapshot,target_status,write_request_id${extraColumns})
         VALUES ($1::uuid,$2::bigint,$3::uuid,$4::uuid,$5::uuid,$6,$7,$8::bigint,$9::bigint,$10::bigint,$11,$12,$13,$14,$15,$16::uuid${extraValues})
         RETURNING ${summary}`,
        [requestId,userId,owner.subject,input.connection_id,input.client_operation_id,fingerprint,input.source_kind,
          input.source_kind === "task" ? input.source_id : null,input.source_kind === "document" ? input.source_id : null,
          projectId,row.version,input.operation,instruction,snapshot,input.target_status ?? null,crypto.randomUUID(), ...(assignee ? [assignee] : []), ...(requester ? [requester] : []), ...(conversations ? [input.request_mode ?? "standard",dueAt,conversationId,input.reply_to_request_id ?? null] : []), ...(attach ? [references] : [])],
      );
      const usage=owner.usage?.AI_USAGE_ENABLED==="true" ? await reserveUsage(client,owner.usage,userId,"request",
        bytes(instruction)+bytes(snapshot??""),{start:started,output:bytes(JSON.stringify(result.rows[0]))}) : undefined;
      await client.query("RELEASE SAVEPOINT bot_request_insert");
      return { ...result.rows[0], ...requestNotice(usage), replayed: false } as SavedBotRequest;
    } catch (error) {
      await client.query("ROLLBACK TO SAVEPOINT bot_request_insert");
      await client.query("RELEASE SAVEPOINT bot_request_insert");
      const code = (error as { code?: string; constraint?: string }).code;
      const constraint = String((error as { constraint?: string }).constraint ?? "");
      if (code === "23514" && constraint === "bot_requests_overnight_queue_limit") throw new BotRequestError("overnight_queue_full");
      if (code === "23514" && constraint === "bot_requests_timing_check") throw new BotRequestError(overnight ? "overnight_not_ready" : "invalid_deadline", null, minimumDueAt);
      if (code !== "23505") throw error;
      if (constraint.includes("pending")) {
        const blocking = await client.query(
          `SELECT source_kind, coalesce(source_task_id,source_document_id)::text AS source_id
           FROM bot_requests WHERE user_id=$1::bigint AND connection_id=$2::uuid AND state='pending' ${visible.request('bot_requests')}${modeStored ? " AND request_mode<>'overnight'" : ""} LIMIT 1`,
          [userId, input.connection_id],
        );
        throw new BotRequestError("pending_request_exists", blocking.rows[0] ? pendingSourceHref(blocking.rows[0]) : null);
      }
      const again = await client.query(
        `SELECT ${summary},fingerprint FROM bot_requests WHERE user_id=$1::bigint AND client_operation_id=$2::uuid${senderFilter}`,
        [userId, input.client_operation_id, ...(requester ? [requester] : [])],
      );
      if (again.rows[0]?.fingerprint === fingerprint) {
        const { fingerprint: _fingerprint, ...summary } = again.rows[0];
        return { ...summary, ...await replayNotice(client,owner.usage,userId), replayed: true } as SavedBotRequest;
      }
      throw new BotRequestError("request_id_conflict");
    }
}

// Resolve both current projects from the request, even for older drafts without source_task_id.
// Hide unavailable drafts without dropping the request itself.
export const HISTORY_DRAFT_JOIN = `LEFT JOIN documents d ON r.state='completed' AND r.operation='create_document_draft'
  AND d.id=r.result_id AND d.user_id=r.user_id AND d.closed_at IS NULL AND NOT d.protection_enabled
  AND ((r.source_kind='task' AND EXISTS (
    SELECT 1 FROM tasks t WHERE t.id=r.source_task_id AND t.user_id=r.user_id
      AND d.project_id IS NOT DISTINCT FROM t.project_id
  )) OR (r.source_kind='document' AND EXISTS (
    SELECT 1 FROM documents src WHERE src.id=r.source_document_id AND src.user_id=r.user_id
      AND src.closed_at IS NULL AND NOT src.protection_enabled AND d.project_id IS NOT DISTINCT FROM src.project_id
  )))`;

const HISTORY = `r.id::text,r.source_kind,coalesce(r.source_task_id,r.source_document_id)::text AS source_id,r.operation,r.state,r.target_status,r.created_at,r.expires_at,r.instruction,
  CASE WHEN r.operation='create_document_draft' THEN d.id ELSE r.result_id END::text AS result_id,r.result_status,r.connection_id::text,
  (r.state='pending' AND r.expires_at>clock_timestamp() AND EXISTS (
    SELECT 1 FROM bot_connections c
    WHERE c.id=r.connection_id AND c.user_id=r.user_id AND c.supabase_subject=r.supabase_subject
      AND (c.revoked_at IS NOT NULL OR c.expires_at<=clock_timestamp())
  )) AS connection_disconnected`;
// Select once in the history snapshot, independently of the creation-ordered page.
const latestTaskDraft = (visible: Awaited<ReturnType<typeof botVisibility>>) => `,(SELECT d.id::text FROM bot_requests completed
  JOIN tasks t ON t.id=completed.source_task_id AND t.user_id=completed.user_id
  JOIN documents d ON d.id=completed.result_id AND d.user_id=completed.user_id AND d.source_task_id=t.id
    AND d.project_id IS NOT DISTINCT FROM t.project_id
  WHERE completed.user_id=$1::bigint AND completed.source_kind='task' AND completed.source_task_id=$3::bigint
    AND completed.operation='create_document_draft' AND completed.state='completed'
    AND d.publication_status='draft' AND ${visible.document('d')}${visible.draft} AND ${visible.task('t')}
  ORDER BY completed.completed_at DESC,completed.id DESC LIMIT 1) AS latest_draft_id`;
function expireDueRequests(client: Client, userId: string) {
  return client.query(
    `UPDATE bot_requests SET state='expired'
     WHERE user_id=$1::bigint AND state='pending' AND expires_at<=clock_timestamp()`,
    [userId],
  );
}
export async function listBrowserBotRequests(client: Client, session: AuthenticatedSession, source?: { source_kind: "task" | "document"; source_id: string }, conversations = false, draftChecks = false) {
  return browser(client, session, false, async userId => {
    await expireDueRequests(client, userId);
    const withConversations = conversations && await conversationStorageReady(client);
    const visible = await botVisibility(client);
    const history = HISTORY + (source?.source_kind === "task" ? latestTaskDraft(visible) : "") +
      (withConversations ? ",r.request_mode,r.due_at,coalesce(r.conversation_id,r.id)::text AS conversation_id,r.reply_to_request_id::text" : "");
    const pack = async (rows: (BotRequestSummary & { connection_disconnected: boolean; latest_draft_id?: string | null })[]) => {
      if (draftChecks) await attachChecks(client,rows.slice(0,50));
      return {
        requests: rows.slice(0, 50).map(({ latest_draft_id: _draft, ...request }) => request),
        truncated: rows.length > 50,
        latest_draft_id: rows[0]?.latest_draft_id ?? null,
      };
    };
    const sourceSql = source ? " AND r.source_kind=$2 AND coalesce(r.source_task_id,r.source_document_id)=$3::bigint" : "";
    const params = source ? [userId, source.source_kind, source.source_id] : [userId];
    // Keep old SQL compatible and retain provenance after a feature rollback.
    // Only a boolean reaches the DTO, never the originating connection ID.
    const storage = await client.query(`SELECT EXISTS(SELECT 1 FROM pg_attribute
      WHERE attrelid=to_regclass('public.bot_requests') AND attname='requester_connection_id' AND NOT attisdropped) AS has_requester`);
    const provenance = storage.rows[0]?.has_requester === true ? "(r.requester_connection_id IS NOT NULL)" : "false";
    await client.query("SAVEPOINT bot_request_list");
    try {
      const result = await client.query(
        `SELECT ${history}, ${provenance} AS created_by_bot,
           CASE WHEN w.state='reserved' AND w.updated_at <= clock_timestamp() - ${WAKE_STALE_AFTER_SQL}
             THEN 'unknown' ELSE w.state END AS wake_state
         FROM bot_requests r ${HISTORY_DRAFT_JOIN}${visible.draft}
         LEFT JOIN bot_request_wakeups w ON w.request_id=r.id
         WHERE r.user_id=$1::bigint${sourceSql} ${visible.request("r")} ORDER BY r.created_at DESC, r.id DESC LIMIT 51`,
        params,
      );
      await client.query("RELEASE SAVEPOINT bot_request_list");
      return pack(result.rows);
    } catch (error) {
      if ((error as { code?: string }).code !== "42P01") throw error;
      await client.query("ROLLBACK TO SAVEPOINT bot_request_list");
      await client.query("RELEASE SAVEPOINT bot_request_list");
      const result = await client.query(
        `SELECT ${history}, ${provenance} AS created_by_bot, NULL::text AS wake_state FROM bot_requests r ${HISTORY_DRAFT_JOIN}${visible.draft} WHERE r.user_id=$1::bigint${sourceSql} ${visible.request("r")} ORDER BY r.created_at DESC, r.id DESC LIMIT 51`,
        params,
      );
      return pack(result.rows);
    }
  });
}
const assigneeFilter = `AND (assignee_slot IS NULL OR EXISTS (SELECT 1 FROM bot_assignee_routes route
       WHERE route.user_id=bot_requests.user_id AND route.slot=bot_requests.assignee_slot AND route.connection_id=bot_requests.connection_id))`;
function missingAssigneeStorage(error: unknown): boolean {
  const code = (error as { code?: string }).code;
  return code === "42P01" || code === "42703";
}
async function withOptionalAssignee<T>(client: Client, query: () => Promise<T>, fallback: () => Promise<T>): Promise<T> {
  await client.query("SAVEPOINT bot_assignee_optional");
  try {
    const result = await query();
    await client.query("RELEASE SAVEPOINT bot_assignee_optional");
    return result;
  } catch (error) {
    if (!missingAssigneeStorage(error)) throw error;
    await client.query("ROLLBACK TO SAVEPOINT bot_assignee_optional");
    await client.query("RELEASE SAVEPOINT bot_assignee_optional");
    return fallback();
  }
}
export async function bindAssigneeRoute(client: Client, session: AuthenticatedSession, raw: unknown, options?: { muse?: boolean }) {
  const input = z.strictObject({ slot: assigneeSlot, connection_id: uuid }).parse(raw);
  if (input.slot === "muse" && options?.muse !== true) throw new BotRequestError("assignee_unconfigured");
  return browser(client, session, true, async userId => {
    const connection = await client.query(
      `SELECT id FROM bot_connections WHERE id=$1::uuid AND user_id=$2::bigint AND supabase_subject=$3::uuid
       AND revoked_at IS NULL AND expires_at>clock_timestamp() AND scopes @> ARRAY['bot_requests:read']::text[]
       AND scopes && ARRAY['documents:draft:create','tasks:status:update']::text[]`,
      [input.connection_id, userId, session.subject],
    );
    if (!connection.rows[0]) throw new BotRequestError("target_unavailable");
    let current: { rows: { connection_id: string }[] };
    try {
      current = await client.query(
        `SELECT connection_id::text FROM bot_assignee_routes WHERE user_id=$1::bigint AND slot=$2 FOR UPDATE`,
        [userId, input.slot],
      );
    } catch (error) {
      if ((error as { code?: string }).code === "42P01") throw new BotRequestError("assignee_unconfigured");
      throw error;
    }
    if (current.rows[0]?.connection_id === input.connection_id) return { slot: input.slot, connection_id: input.connection_id };
    if (current.rows[0]) {
      const pending = await client.query(
        `SELECT 1 FROM bot_requests WHERE user_id=$1::bigint AND assignee_slot=$2 AND state='pending'
         AND expires_at>clock_timestamp() LIMIT 1`,
        [userId, input.slot],
      );
      if (pending.rows[0]) throw new BotRequestError("assignee_pending");
    }
    try {
      await client.query(
        `INSERT INTO bot_assignee_routes (user_id, slot, connection_id) VALUES ($1::bigint,$2,$3::uuid)
         ON CONFLICT (user_id, slot) DO UPDATE SET connection_id=EXCLUDED.connection_id`,
        [userId, input.slot, input.connection_id],
      );
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code === "23505") throw new BotRequestError("assignee_conflict");
      if (code === "42P01") throw new BotRequestError("assignee_unconfigured");
      throw error;
    }
    return { slot: input.slot, connection_id: input.connection_id };
  });
}
async function readAssigneeChoices(client: Client, session: AuthenticatedSession, userId: string, options?: { assignees?: boolean; muse?: boolean }) {
    const connections = await client.query(
      `SELECT id::text, client_name, redirect_host,
         scopes @> ARRAY['documents:draft:create']::text[] AS can_draft,
         scopes @> ARRAY['tasks:status:update']::text[] AS can_status
       FROM bot_connections
       WHERE user_id=$1::bigint AND supabase_subject=$2::uuid AND revoked_at IS NULL AND expires_at>clock_timestamp()
         AND scopes @> ARRAY['bot_requests:read']::text[]
         AND scopes && ARRAY['documents:draft:create','tasks:status:update']::text[]
       ORDER BY authorized_at DESC, id DESC LIMIT 20`,
      [userId, session.subject],
    );
    type AssigneePreview = { slot: (typeof ASSIGNEE_SLOTS)[number]; label: string; connection_id: string | null; connection_stale: boolean; client_name: string | null; redirect_host: string | null; can_draft: boolean; can_status: boolean };
    const unbound = (): AssigneePreview[] => ASSIGNEE_SLOTS.filter(slot => slot !== "muse" || options?.muse === true).map(slot => ({ slot, label: ASSIGNEE_LABELS[slot], connection_id: null, connection_stale: false, client_name: null, redirect_host: null, can_draft: false, can_status: false }));
    let assignees: AssigneePreview[] | undefined;
    if (options?.assignees) {
      assignees = await withOptionalAssignee(client, async () => {
        const routes = await client.query(
          `SELECT slots.slot,
             CASE WHEN c.id IS NOT NULL THEN r.connection_id::text END AS connection_id,
             (r.connection_id IS NOT NULL AND c.id IS NULL) AS connection_stale,
             c.client_name, c.redirect_host,
             COALESCE(c.scopes @> ARRAY['documents:draft:create']::text[], false) AS can_draft,
             COALESCE(c.scopes @> ARRAY['tasks:status:update']::text[], false) AS can_status
           FROM (VALUES ('grok'),('reno'),('cos')${options?.muse ? ",('muse')" : ""}) AS slots(slot)
           LEFT JOIN bot_assignee_routes r ON r.user_id=$1::bigint AND r.slot=slots.slot
           LEFT JOIN bot_connections c ON c.id=r.connection_id AND c.user_id=$1::bigint AND c.supabase_subject=$2::uuid
             AND c.revoked_at IS NULL AND c.expires_at>clock_timestamp()`,
          [userId, session.subject],
        );
        return routes.rows.map(item => ({
          slot: item.slot,
          label: ASSIGNEE_LABELS[item.slot as (typeof ASSIGNEE_SLOTS)[number]],
          connection_id: item.connection_id ?? null,
          connection_stale: item.connection_stale === true,
          client_name: item.client_name ?? null,
          redirect_host: item.redirect_host ?? null,
          can_draft: item.can_draft === true,
          can_status: item.can_status === true,
        }));
      }, async () => unbound());
    }
    return {
      connections: connections.rows as { id: string; client_name: string | null; redirect_host: string | null; can_draft: boolean; can_status: boolean }[],
      ...(assignees ? { assignees } : {}),
    };
}

/** Settings can configure an owner route before any Task or Document exists. */
export function listBrowserBotAssignees(client: Client, session: AuthenticatedSession, options?: { muse?: boolean }) {
  return browser(client, session, false, userId => readAssigneeChoices(client, session, userId, { assignees: true, muse: options?.muse }));
}

export async function previewBrowserBotRequest(client: Client, session: AuthenticatedSession, raw: { source_kind: "task" | "document"; source_id: string }, options?: { assignees?: boolean; muse?: boolean }) {
  return browser(client, session, false, async userId => {
    const visible = await botVisibility(client);
    const table = raw.source_kind === "task" ? "tasks" : "documents";
    const source = await client.query(
      `SELECT s.title, s.xmin::text||':'||to_char(s.updated_at,${stamp})||'Z' AS version,
         ${raw.source_kind === "task" ? "octet_length(s.title)" : attachmentBytesSql(raw.source_kind)} AS attachment_bytes,
         ${attachmentBytesSql(raw.source_kind)} AS task_body_attachment_bytes,
         ${raw.source_kind === "task" ? "s.status" : "s.publication_status"} AS status
       FROM ${table} s WHERE s.id=$1::bigint AND s.user_id=$2::bigint
         AND ${visible.source(raw.source_kind)}
         AND (s.project_id IS NULL OR EXISTS(SELECT 1 FROM projects p WHERE p.id=s.project_id AND p.user_id=s.user_id))`,
      [raw.source_id, userId],
    );
    if (!source.rows[0]) throw new BotRequestError("target_unavailable");
    const row = source.rows[0];
    const choices = await readAssigneeChoices(client, session, userId, options);
    return {
      version: row.version as string,
      title_preview: String(row.title ?? "").slice(0, 200),
      ...(raw.source_kind === "task" ? { task_body_supported: true, task_body_attachment_bytes: Number(row.task_body_attachment_bytes) } : {}),
      attachment_bytes: Number(row.attachment_bytes),
      status: row.status as string,
      ...choices,
    };
  });
}
export async function cancelBrowserBotRequest(client: Client, session: AuthenticatedSession, rawId: unknown): Promise<BotRequestSummary> {
  const requestId = uuid.parse(rawId);
  return browser(client, session, true, async userId => {
    const result = await client.query(`SELECT ${SUMMARY} FROM bot_requests WHERE id=$1::uuid AND user_id=$2::bigint`, [requestId,userId]);
    const row = result.rows[0];
    if (!row) throw new BotRequestError("target_unavailable");
    if (row.state === "cancelled") return row as BotRequestSummary;
    if (row.state !== "pending") throw new BotRequestError("request_not_pending");
    const updated = await client.query(`UPDATE bot_requests SET state='cancelled',cancelled_at=clock_timestamp() WHERE id=$1::uuid AND user_id=$2::bigint AND state='pending' RETURNING ${SUMMARY}`, [requestId,userId]);
    if (!updated.rows[0]) throw new BotRequestError("request_not_pending");
    return updated.rows[0] as BotRequestSummary;
  });
}

const RESULT_LIMIT = 64 * 1024;
const RESPONSE_MARGIN = 1024;
const CURSOR_RESERVE = "A".repeat(512);
function responseBytes(page: { items: BotRequestPageItem[]; next_cursor: string | null }) {
  const message = { jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: JSON.stringify(page) }] } };
  return new TextEncoder().encode(JSON.stringify(message)).length + RESPONSE_MARGIN;
}
function fits(items: BotRequestPageItem[], cursor: string | null) {
  return responseBytes({ items, next_cursor: cursor }) <= RESULT_LIMIT;
}
function shrinkSnapshot(item: BotRequestPageItem, cursor: string | null) {
  if (fits([item], cursor)) return item;
  const points = Array.from(item.source_snapshot ?? "");
  const fitted = { ...item, source_snapshot_truncated: points.length > 0 };
  let low = 0;
  let high = points.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    fitted.source_snapshot = points.slice(0, mid).join("");
    if (fits([fitted], cursor)) low = mid;
    else high = mid - 1;
  }
  fitted.source_snapshot = low === 0 ? null : points.slice(0, low).join("");
  return fitted;
}
export const botRequestReadSchema = z.strictObject({
  view: z.enum(["pending", "completed"]).default("pending"),
  limit: z.number().int().min(1).max(50).default(20),
  cursor: z.string().min(1).max(2048).optional(),
});
export const botRequestExchangeReadSchema = botRequestReadSchema.extend({
  direction: z.enum(["received", "sent"]).default("received"),
}).refine(value => value.direction !== "sent" || value.view === "completed");
// optional overnight filter, listed oldest first. Only offered while BOT_REQUEST_OVERNIGHT_ENABLED is on.
const overnightMode = { mode: z.literal("overnight").optional() };
export const overnightBotRequestReadSchema = botRequestReadSchema.extend(overnightMode);
export const overnightBotRequestExchangeReadSchema = botRequestReadSchema.extend({
  direction: z.enum(["received", "sent"]).default("received"), ...overnightMode,
}).refine(value => value.direction !== "sent" || value.view === "completed")
  .refine(value => value.direction !== "sent" || value.mode === undefined);
export type BotRequestReadInput = z.infer<typeof botRequestReadSchema> & { direction?: "received" | "sent"; mode?: "overnight" };
export interface BotRequestPageItem {
  draft_check?: DraftCheck;
  id: string;
  operation: BotRequestSummary["operation"];
  source_kind: "task" | "document";
  source_id: string;
  source_href: string;
  source_version: string;
  instruction: string;
  source_snapshot: string | null;
  source_snapshot_truncated: boolean;
  source_snapshot_bytes: number;
  project_id: string | null;
  target_status: string | null;
  write_request_id: string;
  state: "pending" | "completed";
  expires_at: string;
  request_mode?: string; due_at?: string | null; conversation_id?: string; reply_to_request_id?: string | null;
  reply_to_result_id?: string | null;
  result_id?: string | null;
  result_status?: string | null;
}
export interface BotRequestPage {
  items: BotRequestPageItem[];
  has_more: boolean;
  last: { at: string; id: string } | null;
}
const ownedDraftResult = (request: "bot_requests" | "parent") => `EXISTS(SELECT 1 FROM documents result
  WHERE NOT result.protection_enabled AND result.id=${request}.result_id AND result.user_id=${request}.user_id
  AND result.closed_at IS NULL AND result.project_id IS NOT DISTINCT FROM ${request}.project_id
  AND (result.project_id IS NULL OR EXISTS(SELECT 1 FROM projects p WHERE p.id=result.project_id AND p.user_id=${request}.user_id)))`;

// Resolve only the direct parent, in the same snapshot and under the same grant as the page.
const replyResult = (visible: Awaited<ReturnType<typeof botVisibility>>, track:boolean) => `(SELECT
  ${track ? "json_build_object('id',parent.result_id::text,'version',(SELECT d.xmin::text FROM documents d WHERE d.id=parent.result_id))" : "parent.result_id::text"}
  FROM bot_requests parent
  WHERE parent.id=bot_requests.reply_to_request_id
    AND parent.user_id=bot_requests.user_id AND parent.connection_id=bot_requests.connection_id
    AND parent.supabase_subject=bot_requests.supabase_subject
    AND parent.project_id IS NOT DISTINCT FROM bot_requests.project_id
    AND parent.source_task_id IS NOT DISTINCT FROM bot_requests.source_task_id
    AND parent.source_document_id IS NOT DISTINCT FROM bot_requests.source_document_id
    AND parent.operation='create_document_draft' AND parent.state='completed'
    AND ${ownedDraftResult("parent")} AND EXISTS (SELECT FROM documents d WHERE d.id=parent.result_id AND ${visible.document("d")})) AS ${track?"reply_link":"reply_to_result_id"},`;

// The source Task is already owner- and project-checked by the list query.
const receivedResult = `CASE
  WHEN operation='create_document_draft' AND ${ownedDraftResult("bot_requests")} THEN result_id::text
  WHEN operation='set_task_status' AND source_kind='task' AND result_id=source_task_id THEN result_id::text
  ELSE NULL END AS result_id, result_status,`;

// Build the established link format from current, accessible documents, in the
// same snapshot as the received request. Never send the persisted IDs directly.
const liveReferences = (visible: Awaited<ReturnType<typeof botVisibility>>) => `(SELECT json_agg(json_build_object('id',d.id::text,'title',left(d.title,100),'version',d.xmin::text) ORDER BY ref.ord)
  FROM unnest(bot_requests.reference_document_ids) WITH ORDINALITY AS ref(id,ord)
  JOIN documents d ON d.id=ref.id WHERE ${visibleReference} AND ${visible.document("d")}) AS live_references,`;
function deliveredInstruction(instruction: string, references?: InstructionReference[] | null) {
  const { text: prompt, needsEdit } = inspectReferenceLines(instruction);
  if (needsEdit) return null;
  return references?.length ? [prompt, ...references.map(referenceLine)].join("\n\n") : prompt;
}

type DeliveredSource = { requestId: string; kind: "document" | "memo" | "task"; id: string };

// Both the request page and the context pack run in the caller's transaction.
// Serialize with completion before appending, so the completion trigger sees
// every receipt. RLS additionally checks the subject and assigned connection.
export async function recordDeliveredSources(client: Client, owner: string, sources: DeliveredSource[]) {
  if (!sources.length) return;
  const ids = [...new Set(sources.map(s => s.requestId))];
  const locked = await client.query(`SELECT id FROM bot_requests WHERE user_id=$1::bigint
    AND id=ANY($2::uuid[]) AND operation='create_document_draft' AND state='pending'
    AND expires_at>clock_timestamp() ORDER BY id FOR SHARE`, [owner,ids]);
  if (locked.rows.length !== ids.length) throw new BotRequestError("target_unavailable");
  await client.query(`INSERT INTO context_request_sources(request_id,owner_id,parent_kind,parent_id)
    SELECT request_id,$1::bigint,kind,id FROM unnest($2::uuid[],$3::text[],$4::bigint[]) AS hit(request_id,kind,id)
    ORDER BY request_id,kind,id ON CONFLICT DO NOTHING`,
    [owner,sources.map(s=>s.requestId),sources.map(s=>s.kind),sources.map(s=>s.id)]);
}

/** Record returned source IDs only. Never claim, expire, or complete a request on read. */
export async function queryBotRequests(
  client: Client,
  session: { kind: "bot"; userId: string; connectionId: string; scopes?: readonly string[] },
  input: BotRequestReadInput,
  cursor: { at: string; id: string } | null,
  options?: { assignees?: boolean; delegation?: boolean; conversations?: boolean; overnight?: boolean; draftChecks?: boolean },
): Promise<BotRequestPage> {
  if (session.kind !== "bot") throw new AuthenticationError("Unauthorized");
  const sent = input.direction === "sent";
  if (sent && (!options?.delegation || input.view !== "completed" || !session.scopes?.includes("bot_requests:create")))
    throw new AuthenticationError("Unauthorized");
  const overnight = input.mode === "overnight";
  if (overnight && (sent || options?.overnight !== true)) throw new AuthenticationError("Unauthorized");
  const wantsConversation = options?.conversations === true || overnight;
  const visible = await botVisibility(client);
  const storage = !sent || wantsConversation ? await requestStorage(client) : undefined;
  const conversations = wantsConversation && storage?.ready === true;
  // Without conversation storage no overnight row can exist.
  if (overnight && !conversations) return { items: [], has_more: false, last: null };
  const track = !!options?.draftChecks && !sent && input.view==="pending" && visible.tracked;
  const params = [session.userId, session.connectionId, input.view, cursor?.at ?? null, cursor?.id ?? null, input.limit + 1];
  const select = (filter: string) => client.query(
    `SELECT id::text, operation, source_kind, coalesce(source_task_id,source_document_id)::text AS source_id,
      CASE WHEN source_kind='task' THEN '/tasks/' ELSE '/documents/' END || coalesce(source_task_id,source_document_id)::text AS source_href,
      source_version, instruction, ${sent ? "NULL::text AS source_snapshot" : "source_snapshot"}, project_id::text, target_status, write_request_id::text, state,
      ${!sent && storage?.references_ready ? liveReferences(visible) : ""}
      ${sent ? "result_id::text,result_status," : input.view === "completed" ? receivedResult : ""}
      ${conversations && !sent ? replyResult(visible,track) : ""}
      ${conversations ? "request_mode, to_char(due_at AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"') AS due_at,coalesce(conversation_id,id)::text AS conversation_id,reply_to_request_id::text," : ""}
      to_char(expires_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS expires_at,
      to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_at
     FROM bot_requests
     WHERE user_id=$1::bigint AND ${sent ? "requester_connection_id" : "connection_id"}=$2::uuid
       AND (($3::text='pending' AND state='pending' AND expires_at>clock_timestamp())
         OR ($3::text='completed' AND state='completed'))
       ${visible.delivery}
       AND ((source_kind='task' AND EXISTS(SELECT 1 FROM tasks t WHERE t.id=source_task_id AND t.user_id=bot_requests.user_id AND ${visible.task('t')}
            AND t.project_id IS NOT DISTINCT FROM bot_requests.project_id))
         OR (source_kind='document' AND EXISTS(SELECT 1 FROM documents d WHERE d.id=source_document_id AND d.user_id=bot_requests.user_id AND NOT d.protection_enabled AND d.closed_at IS NULL
            AND d.project_id IS NOT DISTINCT FROM bot_requests.project_id)))
       AND (project_id IS NULL OR EXISTS(SELECT 1 FROM projects p WHERE p.id=bot_requests.project_id AND p.user_id=bot_requests.user_id))
       AND ($4::timestamptz IS NULL OR ${overnight ? "(created_at,id) > ($4::timestamptz,$5::uuid)" : "(created_at,id) < ($4::timestamptz,$5::uuid)"})
       ${overnight ? "AND request_mode='overnight'" : ""}
       ${sent ? `AND (operation<>'create_document_draft' OR ${ownedDraftResult("bot_requests")})` : ""}
       ${filter}
     ORDER BY ${overnight ? "created_at ASC, id ASC" : "created_at DESC, id DESC"}
     LIMIT $6`,
    params,
  );
  const result = options?.assignees && !sent
    ? await withOptionalAssignee(client, () => select(assigneeFilter), () => select(""))
    : await select("");
  if (options?.draftChecks && !sent && input.view==="completed") await attachChecks(client,result.rows);
  const items: BotRequestPageItem[] = [];
  const delivered: DeliveredSource[] = [];
  // Count scanned rows independently so a held request cannot skip the next
  // readable one, repeat a page, or expose a partial instruction and snapshot.
  let scanned = 0;
  for (const row of result.rows) {
    if (scanned >= input.limit) break;
    const instruction = deliveredInstruction(row.instruction ?? "", row.live_references);
    if (instruction === null) {
      scanned++;
      continue;
    }
    const cursor = scanned + 1 < result.rows.length ? CURSOR_RESERVE : null;
    const snapshot = row.source_snapshot ?? null;
    const item: BotRequestPageItem = {
      id: row.id, operation: row.operation, source_kind: row.source_kind, source_id: row.source_id,
      source_href: row.source_href, source_version: row.source_version, instruction,
      source_snapshot: snapshot, source_snapshot_truncated: false,
      source_snapshot_bytes: snapshot ? new TextEncoder().encode(snapshot).length : 0,
      project_id: row.project_id ?? null, target_status: row.target_status,
      write_request_id: row.write_request_id, state: row.state, expires_at: row.expires_at,
      ...(conversations ? { request_mode: row.request_mode, due_at: row.due_at ?? null, conversation_id: row.conversation_id, reply_to_request_id: row.reply_to_request_id ?? null } : {}),
      ...(conversations && !sent ? { reply_to_result_id: row.reply_link?.id ?? row.reply_to_result_id ?? null } : {}),
      ...(row.draft_check ? {draft_check:row.draft_check} : {}),
      ...(input.view === "completed" ? { result_id: row.result_id ?? null, result_status: row.result_status ?? null } : {}),
    };
    const full = fits([...items, item], cursor);
    if (!full && items.length) break;
    items.push(full ? item : shrinkSnapshot(item, cursor));
    if (visible.tracked && !sent && input.view === "pending" && item.operation === "create_document_draft") {
      for (const ref of row.live_references ?? []) {
        delivered.push({ requestId:item.id, kind:"document", id:ref.id });
      }
      if (item.reply_to_result_id) delivered.push({ requestId:item.id, kind:"document", id:item.reply_to_result_id });
    }
    scanned++;
    if (!full) break;
  }
  await recordDeliveredSources(client,session.userId,delivered);
  if (track) {
    const ids = new Set(delivered.map(d=>d.requestId));
    await recordChecks(client,result.rows.filter(r=>ids.has(r.id)).map(r=>({
      request:r.id,
      receipts:[...(r.live_references??[]),r.reply_link].filter(Boolean)
        .map(link=>({kind:"link",id:link.id,version:link.version,spans:[]})),
    })),"collecting");
  }
  const has_more = scanned < result.rows.length;
  const last = has_more || items.length ? result.rows[scanned - 1] : null;
  return { items, has_more, last: last ? { at: last.cursor_at, id: last.id } : null };
}


export async function conversationStorageReady(client: Client): Promise<boolean> {
  return (await requestStorage(client))?.ready === true;
}

/** Owner-only browser history. Null means conversation storage is unavailable. */
export function readBrowserBotConversation(client: Client, session: AuthenticatedSession, conversationId: string, draftChecks = false) {
  return browser(client, session, false, async userId => {
    if (!await conversationStorageReady(client)) return null;
    const visible = await botVisibility(client);
    const result = await client.query(`SELECT ${HISTORY},${visible.attachment} AS source_attachment,r.request_mode,r.due_at,
      coalesce(r.conversation_id,r.id)::text AS conversation_id,r.reply_to_request_id::text,
      (CASE WHEN r.operation='set_task_status' THEN t.id IS NOT NULL ELSE d.id IS NOT NULL END) AS result_available,
      left(coalesce(d.title,t.title),200) AS result_title,left(d.excerpt,2000) AS result_text,
      (char_length(d.excerpt)>2000) AS result_text_truncated
      FROM bot_requests r ${HISTORY_DRAFT_JOIN}${visible.draft}
      LEFT JOIN tasks t ON r.state='completed' AND r.operation='set_task_status'
        AND t.id=r.result_id AND t.user_id=r.user_id AND t.project_id IS NOT DISTINCT FROM r.project_id
      WHERE r.user_id=$1::bigint AND r.supabase_subject=$2::uuid AND coalesce(r.conversation_id,r.id)=$3::uuid ${visible.request('r')}
      ORDER BY r.created_at DESC,r.id DESC LIMIT 51`, [userId,session.subject,conversationId]);
    if (!result.rows.length) throw new BotRequestError("reply_unavailable");
    if (draftChecks) await attachChecks(client,result.rows.slice(0,50));
    return { conversation_id: conversationId, requests: result.rows.slice(0,50).reverse(), truncated: result.rows.length>50 };
  });
}
