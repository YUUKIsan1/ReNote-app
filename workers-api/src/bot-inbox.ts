import { replayNotice, type UsageEnv } from "./ai-usage.ts";
import { attachChecks } from "./draft-quality.ts";
import type { DraftCheck } from "../../shared/draft-quality.ts";
import { botVisibility } from "./bot-visibility.ts";
import { inspectReferenceLines, stripReferenceLines } from "../../shared/bot-references.ts";
import { z } from "zod";
import type { PoolClient } from "pg";
import {
  ASSIGNEE_LABELS, ASSIGNEE_SLOTS, BotRequestError, HISTORY_DRAFT_JOIN, browser, conversationStorageReady, overnightStorageReady,
  saveOwnerBotRequest, type OwnerRequestInput,
} from "./bot-requests.ts";
import { botDeadlineWindow, type BotDeadlinePolicy } from "./bot-request-deadlines.ts";
import type { AuthenticatedSession } from "./types.ts";
import { emitProductEvent } from "./events.ts";

type Client = Pick<PoolClient, "query">;
const stamp = `'YYYY-MM-DD"T"HH24:MI:SS.US'`;
const VERSION = (alias: string) => `${alias}.xmin::text||':'||to_char(${alias}.updated_at,${stamp})||'Z'`;
export const INBOX_LIMIT = 20;
export const INBOX_DAYS = 7;
export const REVIEW_NOTE_MAX_CHARS = 500;
const inboxCursor = z.string().max(80).refine(value => {
  const [at, id, extra] = value.split("|");
  return extra === undefined && z.iso.datetime({ precision: 6 }).safeParse(at).success && z.uuid().safeParse(id).success;
});
export const inboxPageSchema = z.strictObject({ cursor: inboxCursor.optional() });

/** Home 朝の受け取り. Exactly "true", and conversations (reply_to_request_id) must be on. */
export function botInboxEnabled(env: { BOT_INBOX_ENABLED?: string; BOT_REQUEST_CONVERSATIONS_ENABLED?: string }): boolean {
  return env.BOT_INBOX_ENABLED === "true" && env.BOT_REQUEST_CONVERSATIONS_ENABLED === "true";
}

export class BotInboxUnavailableError extends Error {
  constructor() { super("bot_inbox_unavailable"); }
}
type ReviewErrorCode = "review_not_found" | "review_exists" | "review_not_allowed";
export class BotReviewError extends Error {
  readonly code: ReviewErrorCode;
  constructor(code: ReviewErrorCode) { super(code); this.code = code; }
}

/** add-bot-request-reviews SQL is applied (and the conversation columns redo needs). */
export async function reviewStorageReady(client: Client): Promise<{ ready: boolean; assignee: boolean }> {
  const result = await client.query(`SELECT
    count(*) FILTER (WHERE attname IN ('owner_review','owner_reviewed_at','owner_review_note','owner_review_operation_id'))=4 AS ready,
    count(*) FILTER (WHERE attname='assignee_slot')=1 AS assignee
    FROM pg_attribute WHERE attrelid=to_regclass('public.bot_requests') AND attnum>0 AND NOT attisdropped`);
  const row = result.rows[0] ?? {};
  return { ready: row.ready === true && await conversationStorageReady(client), assignee: row.assignee === true };
}

export type InboxItem = {
  draft_check?: DraftCheck;
  id: string; source_kind: "task" | "document"; source_id: string; source_title: string | null;
  result_id: string | null; result_title: string | null; completed_at: Date | string; bot_name: string;
  task_status: string | null; task_version: string | null;
};

function botName(row: { assignee_slot?: string | null; client_name?: string | null }): string {
  const slot = row.assignee_slot as (typeof ASSIGNEE_SLOTS)[number] | null | undefined;
  if (slot && (ASSIGNEE_SLOTS as readonly string[]).includes(slot)) return ASSIGNEE_LABELS[slot];
  const name = (row.client_name ?? "").trim();
  return name ? Array.from(name).slice(0, 40).join("") : "Bot";
}

const UNREVIEWED = `r.user_id=$1::bigint AND r.supabase_subject=$2::uuid AND r.state='completed'
  AND r.owner_review IS NULL AND r.operation='create_document_draft'
  AND r.completed_at>clock_timestamp()-interval '${INBOX_DAYS} days'`;

/** Owner-only list of completed, unreviewed Document drafts from the last 7 days, newest first. */
export function readBrowserBotInbox(client: Client, session: AuthenticatedSession, cursor?: string, draftChecks = false) {
  return browser(client, session, false, async userId => {
    const after = cursor === undefined ? null : inboxCursor.parse(cursor).split("|");
    const storage = await reviewStorageReady(client);
    if (!storage.ready) throw new BotInboxUnavailableError();
    const visible = await botVisibility(client);
    const result = await client.query(
      `SELECT r.id::text,r.source_kind,coalesce(r.source_task_id,r.source_document_id)::text AS source_id,r.completed_at,
         to_char(r.completed_at AT TIME ZONE 'UTC',${stamp})||'Z' AS page_time,
         left(coalesce(st.title,sd.title),200) AS source_title,
         d.id::text AS result_id,left(d.title,200) AS result_title,
         ${storage.assignee ? "r.assignee_slot" : "NULL::text AS assignee_slot"},c.client_name,
         CASE WHEN d.id IS NOT NULL THEN st.status END AS task_status,
         CASE WHEN st.id IS NOT NULL AND d.id IS NOT NULL THEN ${VERSION("st")} END AS task_version
       FROM bot_requests r
       LEFT JOIN tasks st ON r.source_kind='task' AND st.id=r.source_task_id AND st.user_id=r.user_id
         AND st.project_id IS NOT DISTINCT FROM r.project_id
       LEFT JOIN documents sd ON r.source_kind='document' AND sd.id=r.source_document_id AND sd.user_id=r.user_id
         AND sd.project_id IS NOT DISTINCT FROM r.project_id AND sd.closed_at IS NULL AND NOT sd.protection_enabled
       ${HISTORY_DRAFT_JOIN}${visible.draft}
       LEFT JOIN bot_connections c ON c.id=r.connection_id AND c.user_id=r.user_id
       WHERE ${UNREVIEWED} ${visible.request("r")}
         AND ($3::timestamptz IS NULL OR (r.completed_at,r.id)<($3::timestamptz,$4::uuid))
       ORDER BY r.completed_at DESC,r.id DESC LIMIT ${INBOX_LIMIT + 1}`,
      [userId, session.subject, after?.[0] ?? null, after?.[1] ?? null],
    );
    const count = await client.query(`SELECT count(*)::int AS count FROM bot_requests r WHERE ${UNREVIEWED} ${visible.request("r")}`, [userId, session.subject]);
    const page = result.rows.slice(0, INBOX_LIMIT);
    const last = page.at(-1);
    const items: InboxItem[] = page.map(row => ({
      id: row.id, source_kind: row.source_kind, source_id: row.source_id, source_title: row.source_title ?? null,
      result_id: row.result_id ?? null, result_title: row.result_title ?? null, completed_at: row.completed_at,
      bot_name: botName(row), task_status: row.task_status ?? null, task_version: row.task_version ?? null,
    }));
    if (draftChecks) await attachChecks(client,items);
    return { items, count: Number(count.rows[0]?.count ?? items.length),
      next_cursor: result.rows.length > INBOX_LIMIT && last ? `${last.page_time}|${last.id}` : null };
  });
}

const reviewNote = z.string().trim().min(1).max(2000).refine(v => Array.from(v).length <= REVIEW_NOTE_MAX_CHARS);
export const botReviewSchema = z.strictObject({
  decision: z.enum(["accepted", "redo"]),
  note: reviewNote.optional(),
  expected_task_version: z.string().regex(/^[0-9]{1,10}:\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/).optional(),
  client_operation_id: z.uuid().transform(v => v.toLowerCase()),
}).refine(v => v.decision === "redo" ? v.note !== undefined && v.expected_task_version === undefined : v.note === undefined);

export type ReviewResult = {
  request_id: string; decision: "accepted" | "redo"; reviewed_at: Date | string; replayed: boolean;
  task_update: "approved" | "skipped" | "not_applicable" | null;
  reply: { usage_limited?:true; usage_day?:string; id: string; request_mode: string; due_at: Date | string | null } | null;
};

export function redoInstruction(note: string, parent: string): string {
  // Validate before adding the prefix, which would otherwise hide a first-line reference.
  const original = inspectReferenceLines(parent);
  if (original.needsEdit || stripReferenceLines(note) !== note) throw new BotRequestError("reference_ambiguous");
  const full = `やり直し：${note}\n\n${original.text}`;
  // Truncation could remove the owner's restrictions at the end of the request.
  if (new TextEncoder().encode(full).length > 4096) throw new BotRequestError("snapshot_too_large");
  return full;
}

/**
 * One transaction under the owner lock: record the owner's single review, and for redo save the reply request
 * (same target, connection and assignee). Any failure rolls back both. Undo is client-side (delayed send).
 */
export async function reviewBrowserBotRequest(client: Client, session: AuthenticatedSession, rawId: string, raw: unknown,
  options: { usage?: UsageEnv; overnight: boolean; canNotify: (connectionId: string) => boolean; deadlinePolicy?: BotDeadlinePolicy }): Promise<ReviewResult> {
  const requestId = z.uuid().parse(rawId).toLowerCase();
  const input = botReviewSchema.parse(raw);
  const completion: { value: { userId: string; taskId: string; projectId: string | null } | null } = { value: null };
  const result: ReviewResult = await browser(client, session, true, async userId => {
    const storage = await reviewStorageReady(client);
    if (!storage.ready) throw new BotInboxUnavailableError();
    const visible = await botVisibility(client);
    const found = await client.query(
      `SELECT r.id::text,r.state,r.operation,r.source_kind,coalesce(r.source_task_id,r.source_document_id)::text AS source_id,
         r.project_id::text,d.id::text AS result_id,r.connection_id::text,r.instruction,${visible.attachment} AS source_attachment,
         ${storage.assignee ? "r.assignee_slot" : "NULL::text AS assignee_slot"},
         (r.completed_at>clock_timestamp()-interval '${INBOX_DAYS} days') AS recent,
         r.owner_review,r.owner_reviewed_at,r.owner_review_note,r.owner_review_operation_id::text
       FROM bot_requests r ${HISTORY_DRAFT_JOIN}${visible.draft} WHERE r.id=$1::uuid AND r.user_id=$2::bigint AND r.supabase_subject=$3::uuid ${visible.request("r")}`,
      [requestId, userId, session.subject],
    );
    // browser() holds the exclusive owner lock, so reviews and reply saves for this owner are serialized.
    const row = found.rows[0];
    if (!row) throw new BotReviewError("review_not_found");
    if (row.owner_review) {
      if (row.owner_review_operation_id !== input.client_operation_id || row.owner_review !== input.decision
          || (row.owner_review_note ?? undefined) !== input.note) throw new BotReviewError("review_exists");
      return { request_id: row.id, decision: row.owner_review, reviewed_at: row.owner_reviewed_at, replayed: true,
        task_update: null, reply: input.decision === "redo" ? await findReply(client, userId, input.client_operation_id, options.usage) : null };
    }
    if (row.state !== "completed" || row.operation !== "create_document_draft" || row.recent !== true) throw new BotReviewError("review_not_allowed");

    let taskUpdate: ReviewResult["task_update"] = null;
    let reply: ReviewResult["reply"] = null;
    if (input.decision === "accepted") {
      taskUpdate = row.source_kind === "task" ? await approveSourceTask(client, userId, row, input.expected_task_version, visible,
        (taskId, projectId) => { completion.value = { userId, taskId, projectId }; }) : "not_applicable";
    } else {
      reply = await saveRedoReply(client, session, userId, row, input.note!, input.client_operation_id, storage.assignee, options);
    }
    const updated = await client.query(
      `UPDATE bot_requests SET owner_review=$2,owner_reviewed_at=clock_timestamp(),owner_review_note=$3,owner_review_operation_id=$4::uuid
       WHERE id=$1::uuid AND user_id=$5::bigint AND owner_review IS NULL RETURNING owner_reviewed_at`,
      [requestId, input.decision, input.decision === "redo" ? input.note : null, input.client_operation_id, userId],
    );
    if (!updated.rows[0]) throw new BotReviewError("review_exists");
    return { request_id: requestId, decision: input.decision, reviewed_at: updated.rows[0].owner_reviewed_at, replayed: false, task_update: taskUpdate, reply };
  });
  // browser() has committed. Telemetry must never roll back a review or be emitted on replay.
  if (completion.value && result.task_update === "approved" && !result.replayed) {
    const { userId, taskId, projectId } = completion.value;
    await emitProductEvent(client, userId, "task_completed", { task_id: taskId, ...(projectId ? { project_id: projectId } : {}) });
  }
  return result;
}

async function findReply(client: Client, userId: string, operationId: string, usage?: UsageEnv) {
  const result = await client.query(
    `SELECT id::text,request_mode,due_at FROM bot_requests WHERE user_id=$1::bigint AND client_operation_id=$2::uuid`,
    [userId, operationId],
  );
  return result.rows[0] ? { ...await replayNotice(client, usage, userId), id: result.rows[0].id, request_mode: result.rows[0].request_mode, due_at: result.rows[0].due_at ?? null } : null;
}

/** Same transition as an owner approval: only from pending/in_progress, only at the version the card showed. */
async function approveSourceTask(client: Client, userId: string, row: { source_id: string; project_id: string | null; result_id: string | null }, expected: string | undefined,
  visible: Awaited<ReturnType<typeof botVisibility>>, onApproved: (taskId: string, projectId: string | null) => void) {
  if (!row.result_id) return "skipped" as const;
  if (row.project_id) {
    const project = await client.query("SELECT id FROM projects WHERE id=$1::bigint AND user_id=$2::bigint FOR SHARE", [row.project_id, userId]);
    if (!project.rows[0]) return "skipped" as const;
  }
  const task = await client.query(
    `SELECT t.id::text,t.status,t.project_id::text,t.project_status_option_id::text,${VERSION("t")} AS version
     FROM tasks t JOIN documents d ON d.id=$4::bigint AND d.user_id=t.user_id
       AND d.project_id IS NOT DISTINCT FROM t.project_id AND d.closed_at IS NULL AND NOT d.protection_enabled${visible.draft}
     WHERE ${visible.task("t")} AND t.id=$1::bigint AND t.user_id=$2::bigint AND t.project_id IS NOT DISTINCT FROM $3::bigint
     FOR UPDATE OF t FOR SHARE OF d`, [row.source_id, userId, row.project_id, row.result_id]);
  const current = task.rows[0];
  if (!current) return "skipped" as const;
  if (!["pending", "in_progress"].includes(current.status)) return "not_applicable" as const;
  if (!expected || current.version !== expected) return "skipped" as const;
  await client.query(
    `UPDATE tasks t SET status='approved',approved_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP,
       project_status_option_id=CASE WHEN t.project_id IS NULL THEN NULL ELSE (SELECT o.id FROM project_status_options o
         WHERE o.project_id=t.project_id AND o.canonical_status='approved' ORDER BY o.position,o.id LIMIT 1) END
     WHERE t.id=$1::bigint AND t.user_id=$2::bigint`, [current.id, userId]);
  await client.query(
    `INSERT INTO task_status_events (task_id,event_type,from_status,to_status,created_at,updated_at)
     VALUES ($1::bigint,'status_changed',$2,'approved',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)`, [current.id, current.status]);
  onApproved(current.id, current.project_id);
  return "approved" as const;
}

async function saveRedoReply(client: Client, session: AuthenticatedSession, userId: string,
  row: { id: string; source_kind: "task" | "document"; source_id: string; connection_id: string; instruction: string; source_attachment: "none"|"title"|"body"; assignee_slot: string | null },
  note: string, operationId: string, assigneeStored: boolean,
  options: { usage?: UsageEnv; overnight: boolean; canNotify: (connectionId: string) => boolean; deadlinePolicy?: BotDeadlinePolicy }) {
  const table = row.source_kind === "task" ? "tasks" : "documents";
  const source = await client.query(`SELECT ${VERSION("s")} AS version FROM ${table} s WHERE s.id=$1::bigint AND s.user_id=$2::bigint`, [row.source_id, userId]);
  if (!source.rows[0]) throw new BotRequestError("target_unavailable");
  const overnight = options.overnight && await overnightStorageReady(client);
  const canNotify = options.canNotify(row.connection_id);
  const input: OwnerRequestInput = {
    client_operation_id: operationId,
    connection_id: row.connection_id,
    source_kind: row.source_kind,
    source_id: row.source_id,
    expected_source_version: source.rows[0].version,
    operation: "create_document_draft",
    instruction: redoInstruction(note, row.instruction),
    include_source_text: row.source_attachment==="title" || row.source_attachment==="body",
    ...(row.source_attachment==="body" && row.source_kind==="task" ? {include_task_body:true} : {}),
    reply_to_request_id: row.id,
    ...(overnight ? { request_mode: "overnight" as const } : { request_mode: "deadline" as const, due_at: botDeadlineWindow(canNotify, options.deadlinePolicy).recommended_due_at }),
  };
  const slot = assigneeStored && row.assignee_slot && (ASSIGNEE_SLOTS as readonly string[]).includes(row.assignee_slot)
    ? row.assignee_slot as (typeof ASSIGNEE_SLOTS)[number] : null;
  // A redo reuses the prompt, never the previous request's attachment permissions.
  const saved = await saveOwnerBotRequest(client, { userId, subject: session.subject, usage:options.usage }, input, slot, null, true, canNotify, options.deadlinePolicy);
  return { ...(saved.usage_limited ? {usage_limited:true as const, usage_day:saved.usage_day}:{}), id: saved.id, request_mode: saved.request_mode ?? (overnight ? "overnight" : "deadline"), due_at: saved.due_at ?? null };
}
