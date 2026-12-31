import { attachChecks, recordCheck } from "./draft-quality.ts";
import { botVisibility } from "./bot-visibility.ts";
import { inspectReferenceLines } from "../../shared/bot-references.ts";
import { recordDocumentRevision } from "./document-revisions.ts";
import { z } from "zod";
import type { PoolClient } from "pg";
export { botWritesEnabled } from "./bot-controls.ts";
import { AuthenticationError } from "./auth.ts";
import { requestFingerprint } from "./idempotency.ts";
import { recordAudit, type AuditEntry } from "./audit.ts";
import { insertProductEvents } from "./events.ts";
import { appendDocumentSheetRows, SheetConflictError } from "./document-sheets.ts";
import { DocumentNotFoundError, DocumentValidationError } from "./documents.ts";
import type { BotSession } from "./types.ts";

type Client = Pick<PoolClient, "query">;
const id = z
  .string()
  .regex(/^[1-9][0-9]{0,18}$/)
  .refine(
    (v) => /^[1-9][0-9]{0,18}$/.test(v) && BigInt(v) <= 9223372036854775807n,
  );
const version = z
  .string()
  .regex(/^[0-9]{1,10}:\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/);
const requestId = z.uuid().transform((v) => v.toLowerCase());
const draftFields = {
  request_id: requestId,
  project_id: id.optional(),
  title: z.string().trim().min(1).max(200),
  body: z
    .string()
    .max(65536)
    .refine((v) => new TextEncoder().encode(v).byteLength <= 65536),
};
const statusFields = {
  request_id: requestId,
  task_id: id,
  expected_version: version,
  status: z.enum(["pending", "in_progress"]),
};
export const draftWriteSchema = z.strictObject(draftFields);
export const statusWriteSchema = z.strictObject(statusFields);
export const linkedRequestIdHint = "bot_request_idを付けて依頼を完了するときは、request_idにlist_bot_requestsで取得したその依頼のwrite_request_idを渡してください。";
export const linkedProjectHint = "依頼の下書きは同じ項目のproject_idをそのまま渡し、nullのときだけ省略する。再試行でもbot_request_idとrequest_idの組を維持し、単独の下書きとして保存しない。";
const linkedRequestId = requestId.describe(linkedRequestIdHint);
export const linkedDraftWriteSchema = z.strictObject({ ...draftFields, project_id: draftFields.project_id.describe(linkedProjectHint), request_id: linkedRequestId, bot_request_id: requestId.optional() });
export const linkedStatusWriteSchema = z.strictObject({ ...statusFields, request_id: linkedRequestId, bot_request_id: requestId.optional() });
// append-only tools. Cell values are re-validated by the shared sheet parser against the stored columns.
const SECTION_BODY_BYTES = 16 * 1024;
const DOCUMENT_BODY_BYTES = 65536; // Same ceiling as create_document_draft and get_document.
const cellValue = z.union([z.string().max(4096), z.number().finite(), z.boolean(), z.null()]);
const sheetRowInput = z.record(z.string().max(64), cellValue)
  .refine((row) => Object.keys(row).length >= 1 && Object.keys(row).length <= 20);
const sheetAppendFields = {
  request_id: requestId,
  document_id: id,
  expected_revision: z.number().int().min(0).max(2147483647),
  rows: z.array(sheetRowInput).min(1).max(20),
};
const sectionAppendFields = {
  request_id: requestId,
  document_id: id,
  expected_version: version,
  heading: z.string().trim().min(1).max(200).refine((v) => !/[\r\n]/.test(v)),
  body: z.string().min(1).max(SECTION_BODY_BYTES)
    .refine((v) => new TextEncoder().encode(v).byteLength <= SECTION_BODY_BYTES),
};
export const sheetAppendSchema = z.strictObject(sheetAppendFields);
export const linkedSheetAppendSchema = z.strictObject({ ...sheetAppendFields, bot_request_id: requestId.optional() });
export const sectionAppendSchema = z.strictObject(sectionAppendFields);
export const linkedSectionAppendSchema = z.strictObject({ ...sectionAppendFields, bot_request_id: requestId.optional() });
/** The exact text appended after the existing body. Existing characters are never rewritten. */
export const appendedSection = (heading: string, body: string) => `\n\n## ${heading}\n\n${body}`;
export class BotWriteError extends Error {
  readonly code:
    | "target_unavailable"
    | "version_conflict"
    | "status_not_allowed"
    | "request_id_conflict"
    | "request_unavailable"
    | "request_expired"
    | "invalid_rows"
    | "document_too_large";
  constructor(code: BotWriteError["code"]) {
    super(code);
    this.code = code;
  }
}
class LinkedProjectMismatch extends BotWriteError {
  constructor() {
    super("request_id_conflict");
  }
}
export class LinkedRequestIdMismatch extends BotWriteError {
  constructor() {
    super("request_id_conflict");
  }
}
const STAMP = `'YYYY-MM-DD"T"HH24:MI:SS.US'`;
const checkHint = '保存しました。点検後にlist_bot_requestsでview="completed"を指定し、同じ依頼のdraft_checkを確認できます。未点検の項目は問題なしと判断しないでください。';
const VERSION = (alias: string) =>
  `${alias}.xmin::text || ':' || to_char(${alias}.updated_at, ${STAMP}) || 'Z'`;
type Tool = "create_document_draft" | "set_task_status";
export type AppendTool = "append_sheet_rows" | "append_document_section";
export function botWriteHint(error: BotWriteError, tool: Tool | AppendTool,
  available: { documents: boolean; tasks: boolean; received: boolean }): string | undefined {
  if (error instanceof LinkedRequestIdMismatch) return linkedRequestIdHint;
  if (error instanceof LinkedProjectMismatch) return linkedProjectHint;
  switch (error.code) {
    case "version_conflict": {
      const task = tool === "set_task_status";
      const read = task ? (available.tasks ? "list_tasks" : null) : (available.documents ? "get_document" : null);
      const field = tool === "append_sheet_rows" ? "sheet.revision" : "version";
      return `${read ? read + "で" : "利用者に"}最新の${field}を確認し、同じrequest_idで再試行してください。`;
    }
    case "document_too_large":
      return tool === "append_document_section"
        ? "追記本文は16KiB以内、見出しを含む追記後の全文は64KiB以内です。内容を絞って再試行してください。"
        : "下書き本文をUTF-8で64KiB以内に絞って再試行してください。";
    case "invalid_rows":
      return (available.documents ? "get_documentのsheet.columns" : "利用者に確認した列定義") +
        "の列ID・型・選択肢に合わせて行を作り直してください。";
    case "request_id_conflict":
      return "同じ操作の再送は内容を変えず、別内容の新しい操作に限り別のUUIDをrequest_idに指定してください。";
    case "request_expired":
      return available.received ? 'list_bot_requestsでview="pending"の最新の未処理依頼を確認してください。' : "利用者に最新の依頼を確認してください。";
  }
}

// The SDK validates inputs before calling a tool. Advertise the same maximum
// but let the write boundary return a stable error code for oversized bodies.
export const draftToolBody = z.string().meta({ maxLength: DOCUMENT_BODY_BYTES });
export const sectionToolBody = z.string().min(1).meta({ maxLength: SECTION_BODY_BYTES });

const scopeFor = (tool: Tool | AppendTool) =>
  tool === "create_document_draft"
    ? "documents:draft:create"
    : tool === "set_task_status" ? "tasks:status:update" : "documents:append";
export interface BotWriteResult {
  id: string;
  status: string;
  version: string;
  draft_check_hint?: string;
  href: string;
}
const dto = (
  tool: Tool,
  row: { id: string; status: string; version: string },
): BotWriteResult => ({
  id: row.id,
  status: row.status,
  version: row.version,
  href: `/${tool === "create_document_draft" ? "documents" : "tasks"}/${row.id}`,
});

async function ownedProject(
  client: Client,
  session: BotSession,
  projectId: string,
): Promise<void> {
  const result = await client.query(
    "SELECT id FROM projects WHERE id=$1::bigint AND user_id=$2::bigint FOR SHARE",
    [projectId, session.userId],
  );
  if (!result.rows[0]) throw new BotWriteError("target_unavailable");
}
async function ownedTask(client: Client, session: BotSession, taskId: string) {
  const before = await client.query(
    "SELECT project_id::text FROM tasks WHERE id=$1::bigint AND user_id=$2::bigint",
    [taskId, session.userId],
  );
  if (!before.rows[0]) throw new BotWriteError("target_unavailable");
  const projectId = before.rows[0].project_id;
  if (projectId) await ownedProject(client, session, projectId);
  const visible = await botVisibility(client);
  const locked = await client.query(
    `SELECT t.id::text,t.status,t.project_id::text,${VERSION("t")} AS version
    FROM tasks t WHERE t.id=$1::bigint AND t.user_id=$2::bigint AND t.project_id IS NOT DISTINCT FROM $3::bigint AND ${visible.task("t")} FOR UPDATE`,
    [taskId, session.userId, projectId],
  );
  if (!locked.rows[0]) throw new BotWriteError("target_unavailable");
  return locked.rows[0] as {
    id: string;
    status: string;
    project_id: string | null;
    version: string;
  };
}

/** Caller owns the Bot grant transaction. SAVEPOINT is essential: the MCP SDK catches tool exceptions. */
export async function runBotWrite(
  client: Client,
  session: BotSession,
  tool: Tool,
  raw: unknown,
  attemptId: string,
  signal: AbortSignal,
  onAudit?: (entry: AuditEntry) => void,
  options?: { botRequestsEnabled?: boolean; assigneesEnabled?: boolean; draftChecks?: boolean },
): Promise<BotWriteResult> {
  if (session.kind !== "bot" || !session.scopes.includes(scopeFor(tool)))
    throw new AuthenticationError("Unauthorized");
  const linked = options?.botRequestsEnabled === true;
  const input =
    tool === "create_document_draft"
      ? (linked ? linkedDraftWriteSchema : draftWriteSchema).parse(raw)
      : (linked ? linkedStatusWriteSchema : statusWriteSchema).parse(raw);
  if ("bot_request_id" in input && input.bot_request_id === undefined) delete input.bot_request_id;
  const botRequestId = "bot_request_id" in input ? input.bot_request_id : undefined;
  if (botRequestId && !session.scopes.includes("bot_requests:read"))
    throw new AuthenticationError("Unauthorized");
  signal.throwIfAborted();
  let deniedTarget: { type: "task" | "project" | "document"; id: string } | undefined =
    "task_id" in input ? { type: "task", id: input.task_id }
      : input.project_id ? { type: "project", id: input.project_id } : undefined;
  await client.query("SAVEPOINT bot_write");
  try {
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [
      `bot-write:${session.connectionId}:${input.request_id}`,
    ]);
    const fingerprint = requestFingerprint({ tool, input });
    let linkedRequest: {
      source_kind: "task" | "document"; source_task_id: string | null; source_document_id: string | null;
      project_id: string | null; state: string; actionable: boolean;
    } | undefined;
    let assigneeSql = options?.assigneesEnabled
      ? ` AND (assignee_slot IS NULL OR EXISTS (SELECT 1 FROM bot_assignee_routes route
          WHERE route.user_id=bot_requests.user_id AND route.slot=bot_requests.assignee_slot AND route.connection_id=bot_requests.connection_id))`
      : "";
    if (botRequestId) {
      const loadRequest = async (filter: string) => {
        const requestSql =
          `SELECT operation, source_kind, source_task_id::text, source_document_id::text, project_id::text, source_version, target_status,
            write_request_id::text, state, instruction, expires_at > clock_timestamp() AS actionable
           FROM bot_requests WHERE id=$1::uuid AND user_id=$2::bigint AND connection_id=$3::uuid${filter}`;
        // Update policies expose only pending rows, so a completed replay is not visible FOR UPDATE.
        const locked = await client.query(`${requestSql} FOR UPDATE`, [botRequestId, session.userId, session.connectionId]);
        const request = locked.rows[0] ?? (await client.query(requestSql, [botRequestId, session.userId, session.connectionId])).rows[0];
        return { request, pendingVisible: Boolean(locked.rows[0]) };
      };
      let loaded;
      if (assigneeSql) {
        await client.query("SAVEPOINT bot_assignee_write");
        try {
          loaded = await loadRequest(assigneeSql);
          await client.query("RELEASE SAVEPOINT bot_assignee_write");
        } catch (error) {
          const code = (error as { code?: string }).code;
          if (code !== "42P01" && code !== "42703") throw error;
          await client.query("ROLLBACK TO SAVEPOINT bot_assignee_write");
          await client.query("RELEASE SAVEPOINT bot_assignee_write");
          assigneeSql = "";
          loaded = await loadRequest("");
        }
      } else {
        loaded = await loadRequest("");
      }
      const request = loaded.request;
      if (!request || (request.state === "pending" && (!loaded.pendingVisible || inspectReferenceLines(request.instruction ?? "").needsEdit)))
        throw new BotWriteError("request_unavailable");
      linkedRequest = request;
      if (request.write_request_id !== input.request_id) throw new LinkedRequestIdMismatch();
      if (request.operation !== tool)
        throw new BotWriteError("request_id_conflict");
      if ("task_id" in input) {
        if (request.source_kind !== "task" || request.source_task_id !== input.task_id ||
          request.target_status !== input.status || request.source_version !== input.expected_version)
          throw new BotWriteError("request_id_conflict");
      } else if ((request.project_id ?? null) !== (input.project_id ?? null)) {
        throw new LinkedProjectMismatch();
      }
    }
    const found = await client.query(
      `SELECT tool,fingerprint,target_id::text AS id,status,version FROM bot_write_receipts
      WHERE connection_id=$1::uuid AND request_id=$2::uuid`,
      [session.connectionId, input.request_id],
    );
    const receipt = found.rows[0];
    if (
      receipt &&
      (receipt.tool !== tool || receipt.fingerprint !== fingerprint)
    )
      throw new BotWriteError("request_id_conflict");
    if (!receipt && linkedRequest && linkedRequest.state !== "pending") throw new BotWriteError("request_unavailable");
    if (!receipt && linkedRequest && !linkedRequest.actionable) throw new BotWriteError("request_expired");
    // Lock the project before its source task, matching task moves and deletion.
    if ("title" in input && input.project_id) await ownedProject(client, session, input.project_id);
    if (linkedRequest && (!receipt || "title" in input)) {
      const sourceId = linkedRequest.source_kind === "task" ? linkedRequest.source_task_id : linkedRequest.source_document_id;
      const table = linkedRequest.source_kind === "task" ? "tasks" : "documents";
      const visible = await botVisibility(client);
      const live = await client.query(
        `SELECT 1 FROM ${table} s WHERE s.id=$1::bigint AND s.user_id=$2::bigint
           AND s.project_id IS NOT DISTINCT FROM $3::bigint
           AND ${visible.source(linkedRequest.source_kind)}
           AND ($3::bigint IS NULL OR EXISTS(SELECT 1 FROM projects p WHERE p.id=$3::bigint AND p.user_id=$2::bigint))
           ${"title" in input ? "FOR SHARE OF s" : ""}`,
        [sourceId, session.userId, linkedRequest.project_id],
      );
      if (!live.rows[0]) throw new BotWriteError("request_unavailable");
    }
    let current: Awaited<ReturnType<typeof ownedTask>> | undefined;
    if ("task_id" in input)
      current = await ownedTask(client, session, input.task_id);
    else {
      if (receipt) {
        deniedTarget = { type: "document", id: receipt.id };
        const visible = await botVisibility(client);
        const target = await client.query(
          `SELECT id FROM documents WHERE id=$1::bigint AND user_id=$2::bigint
          AND project_id IS NOT DISTINCT FROM $3::bigint
          AND ${visible.document("documents")} FOR SHARE`,
          [receipt.id, session.userId, input.project_id ?? null],
        );
        if (!target.rows[0]) throw new BotWriteError("target_unavailable");
      }
    }
    if (receipt) {
      signal.throwIfAborted();
      await client.query("RELEASE SAVEPOINT bot_write");
      const replay = dto(tool, receipt);
      if (options?.draftChecks && botRequestId && tool==="create_document_draft") {
        const rows = [{id:String(botRequestId),result_id:receipt.id,draft_check:undefined}];
        await attachChecks(client,rows);
        if (rows[0].draft_check) return {...replay,draft_check_hint:checkHint};
      }
      return replay;
    }
    let result: BotWriteResult;
    let summary: {
      connection_id: string;
      changed: boolean;
      from_status?: "pending" | "in_progress";
      to_status?: "pending" | "in_progress";
    };
    if ("task_id" in input && current) {
      if (linkedRequest && (current.project_id ?? null) !== linkedRequest.project_id)
        throw new BotWriteError("request_id_conflict");
      if (current.version !== input.expected_version)
        throw new BotWriteError("version_conflict");
      if (current.status !== "pending" && current.status !== "in_progress")
        throw new BotWriteError("status_not_allowed");
      const changed = current.status !== input.status;
      result = dto(tool, current);
      if (changed) {
        const updated = await client.query(
          `UPDATE tasks t SET status=$3,updated_at=clock_timestamp(),
          project_status_option_id=(SELECT id FROM project_status_options WHERE project_id=$4::bigint AND canonical_status=$3 ORDER BY position,id LIMIT 1)
          WHERE t.id=$1::bigint AND t.user_id=$2::bigint RETURNING t.id::text,t.status,${VERSION("t")} AS version`,
          [input.task_id, session.userId, input.status, current.project_id],
        );
        result = dto(tool, updated.rows[0]);
        await client.query(
          `INSERT INTO task_status_events (task_id,event_type,from_status,to_status,created_at,updated_at)
          VALUES ($1::bigint,'status_changed',$2,$3,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)`,
          [input.task_id, current.status, input.status],
        );
      }
      summary = {
        connection_id: session.connectionId,
        changed,
        from_status: current.status,
        to_status: input.status,
      };
    } else if ("title" in input) {
      const inserted = await client.query(
        `INSERT INTO documents AS d
        (user_id,project_id,title,excerpt,source_task_id,document_type,document_kind,post_format,publication_status,generated_at,created_at,updated_at)
        VALUES ($1::bigint,$2::bigint,$3,$4,$5::bigint,'draft','knowledge','article','draft',NOW(),NOW(),NOW())
        RETURNING d.id::text,d.publication_status AS status,${VERSION("d")} AS version`,
        [session.userId, input.project_id ?? null, input.title, input.body,
          linkedRequest?.source_kind === "task" ? linkedRequest.source_task_id : null],
      );
      result = dto(tool, inserted.rows[0]);
      summary = { connection_id: session.connectionId, changed: true };
    } else throw new BotWriteError("target_unavailable");
    if (botRequestId) {
      const completed = await client.query(
        `UPDATE bot_requests SET state='completed', completed_at=clock_timestamp(),
          result_id=$4::bigint, result_status=$5, result_version=$6
         WHERE id=$1::uuid AND user_id=$2::bigint AND connection_id=$3::uuid
           AND state='pending' AND expires_at>clock_timestamp()
           AND write_request_id=$7::uuid AND operation=$8${assigneeSql}
         RETURNING id`,
        [botRequestId, session.userId, session.connectionId, result.id, result.status, result.version, input.request_id, tool],
      );
      if (!completed.rows[0]) throw new BotWriteError("request_expired");
      if (tool==="create_document_draft" && options?.draftChecks && await recordCheck(client,completed.rows[0].id)) {
        result.draft_check_hint = checkHint;
      }
    }
    const audit: AuditEntry = {
      result: "success",
      actorUserId: session.userId,
      action:
        tool === "create_document_draft"
          ? "bot.document_draft_created"
          : "bot.task_status_changed",
      targetType: tool === "create_document_draft" ? "document" : "task",
      targetId: result.id,
      requestId: attemptId,
      summary,
    };
    await recordAudit(client, audit);
    await client.query(
      `INSERT INTO bot_write_receipts (connection_id,request_id,tool,fingerprint,target_id,status,version)
      VALUES ($1::uuid,$2::uuid,$3,$4,$5::bigint,$6,$7)`,
      [
        session.connectionId,
        input.request_id,
        tool,
        fingerprint,
        result.id,
        result.status,
        result.version,
      ],
    );
    signal.throwIfAborted();
    await client.query("RELEASE SAVEPOINT bot_write");
    onAudit?.(audit);
    return result;
  } catch (error) {
    await client.query("ROLLBACK TO SAVEPOINT bot_write");
    await client.query("RELEASE SAVEPOINT bot_write");
    if (error instanceof BotWriteError && error.code === "target_unavailable") {
      // Current schemas/paths always set a target before this error; preserve that invariant when adding tools.
      if (!deniedTarget) throw new Error("Bot audit target is unavailable");
      signal.throwIfAborted();
      const audit: AuditEntry = {
        actorUserId: session.userId,
        action: tool === "set_task_status" ? "bot.task_status_changed" : "bot.document_draft_created",
        targetType: deniedTarget.type,
        targetId: deniedTarget.id,
        requestId: attemptId,
        result: "denied",
        summary: { connection_id: session.connectionId, changed: false, reason: "target_unavailable" },
      };
      // Outside the operation savepoint. The SDK catches the tool error, so
      // the grant transaction commits this denial; INSERT failure stays generic.
      await recordAudit(client, audit);
      signal.throwIfAborted();
      onAudit?.(audit);
    }
    throw error;
  }
}

export interface BotSheetAppendResult { document_id: string; revision: number; appended_rows: number; href: string }
export interface BotSectionAppendResult { document_id: string; version: string; appended_bytes: number; href: string }
const bytes = (value: string) => new TextEncoder().encode(value).byteLength;

/**
 * append_sheet_rows / append_document_section. Same envelope as runBotWrite:
 * scope check, SAVEPOINT, per-request advisory lock, bot_write_receipts replay and one audit row.
 * Caller owns the Bot grant transaction. bot_request_id is validated only (owner, this connection, pending); never completed here.
 */
export async function runBotAppend(
  client: Client,
  session: BotSession,
  tool: AppendTool,
  raw: unknown,
  attemptId: string,
  signal: AbortSignal,
  onAudit?: (entry: AuditEntry) => void,
  options?: { botRequestsEnabled?: boolean; origins?: readonly string[] },
): Promise<BotSheetAppendResult | BotSectionAppendResult> {
  if (session.kind !== "bot" || !session.scopes.includes(scopeFor(tool)))
    throw new AuthenticationError("Unauthorized");
  const linked = options?.botRequestsEnabled === true;
  const input = tool === "append_sheet_rows"
    ? (linked ? linkedSheetAppendSchema : sheetAppendSchema).parse(raw)
    : (linked ? linkedSectionAppendSchema : sectionAppendSchema).parse(raw);
  if ("bot_request_id" in input && input.bot_request_id === undefined) delete input.bot_request_id;
  const botRequestId = "bot_request_id" in input ? input.bot_request_id : undefined;
  if (botRequestId && !session.scopes.includes("bot_requests:read"))
    throw new AuthenticationError("Unauthorized");
  signal.throwIfAborted();
  const target = { type: "document" as const, id: input.document_id };
  const action = tool === "append_sheet_rows" ? "bot.sheet_rows_appended" as const : "bot.document_appended" as const;
  const section = "heading" in input ? appendedSection(input.heading, input.body) : "";
  const replayDto = (row: { id: string; version: string }) =>
    "rows" in input
      ? { document_id: row.id, revision: Number(row.version), appended_rows: input.rows.length, href: `/documents/${row.id}` }
      : { document_id: row.id, version: row.version, appended_bytes: bytes(section), href: `/documents/${row.id}` };
  await client.query("SAVEPOINT bot_write");
  try {
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [
      `bot-write:${session.connectionId}:${input.request_id}`,
    ]);
    const fingerprint = requestFingerprint({ tool, input });
    const found = await client.query(
      `SELECT tool,fingerprint,target_id::text AS id,status,version FROM bot_write_receipts
      WHERE connection_id=$1::uuid AND request_id=$2::uuid`,
      [session.connectionId, input.request_id],
    );
    const receipt = found.rows[0];
    if (receipt && (receipt.tool !== tool || receipt.fingerprint !== fingerprint))
      throw new BotWriteError("request_id_conflict");
    // Owner's Document in an owner Project (or unfiled). Anything else is indistinguishable from absent.
    const visible = await botVisibility(client);
    const owned = await client.query(
      `SELECT d.content_format,d.publication_status FROM documents d
       WHERE d.id=$1::bigint AND d.user_id=$2::bigint AND ${visible.document("d")}
         AND (d.project_id IS NULL OR EXISTS(SELECT 1 FROM projects p WHERE p.id=d.project_id AND p.user_id=$2::bigint))`,
      [receipt ? receipt.id : input.document_id, session.userId],
    );
    if (!owned.rows[0]) throw new BotWriteError("target_unavailable");
    if (receipt) {
      signal.throwIfAborted();
      await client.query("RELEASE SAVEPOINT bot_write");
      return replayDto(receipt);
    }
    if (botRequestId) {
      const request = await client.query(
        `SELECT state, instruction, expires_at > clock_timestamp() AS actionable FROM bot_requests
         WHERE id=$1::uuid AND user_id=$2::bigint AND connection_id=$3::uuid`,
        [botRequestId, session.userId, session.connectionId],
      );
      if (!request.rows[0] || request.rows[0].state !== "pending" || inspectReferenceLines(request.rows[0].instruction ?? "").needsEdit)
        throw new BotWriteError("request_unavailable");
      if (!request.rows[0].actionable) throw new BotWriteError("request_expired");
    }
    const format = tool === "append_sheet_rows" ? "sheet" : "page";
    if (owned.rows[0].content_format !== format || owned.rows[0].publication_status !== "draft")
      throw new BotWriteError("status_not_allowed");
    let stored: { version: string };
    let result: BotSheetAppendResult | BotSectionAppendResult;
    let summary: AuditEntry["summary"];
    if ("rows" in input) {
      let appended;
      try {
        appended = await appendDocumentSheetRows(client, session.userId, input.document_id, {
          expectedRevision: input.expected_revision, rows: input.rows, operationId: input.request_id, fingerprint,
        }, options?.origins ?? []);
      } catch (error) {
        if (error instanceof SheetConflictError) throw new BotWriteError("version_conflict");
        if (error instanceof DocumentValidationError) throw new BotWriteError("invalid_rows");
        if (error instanceof DocumentNotFoundError) throw new BotWriteError("target_unavailable");
        throw error;
      }
      stored = { version: String(appended.revision) };
      result = { document_id: input.document_id, revision: appended.revision, appended_rows: appended.appended, href: `/documents/${input.document_id}` };
      summary = { connection_id: session.connectionId, changed: true, row_count: appended.appended };
    } else {
      const locked = await client.query(
        `SELECT ${VERSION("d")} AS version, octet_length(coalesce(d.excerpt,'')) AS body_bytes FROM documents d
         WHERE d.id=$1::bigint AND d.user_id=$2::bigint AND d.content_format='page' AND d.publication_status='draft' AND ${visible.document("d")}
           AND (d.project_id IS NULL OR EXISTS(SELECT 1 FROM projects p WHERE p.id=d.project_id AND p.user_id=$2::bigint))
         FOR UPDATE OF d`,
        [input.document_id, session.userId],
      );
      if (!locked.rows[0]) throw new BotWriteError("target_unavailable");
      if (locked.rows[0].version !== input.expected_version) throw new BotWriteError("version_conflict");
      const appendedBytes = bytes(section);
      if (Number(locked.rows[0].body_bytes) + appendedBytes > DOCUMENT_BODY_BYTES) throw new BotWriteError("document_too_large");
      await recordDocumentRevision(client, session.userId, input.document_id, "bot");
      // Append only: the stored prefix is concatenated server-side, never re-sent or rewritten.
      const updated = await client.query(
        `UPDATE documents d SET excerpt=coalesce(d.excerpt,'') || $3, updated_at=NOW()
         WHERE d.id=$1::bigint AND d.user_id=$2::bigint AND d.content_format='page' AND d.publication_status='draft' AND ${visible.document("d")}
         RETURNING ${VERSION("d")} AS version`,
        [input.document_id, session.userId, section],
      );
      if (!updated.rows[0]) throw new BotWriteError("target_unavailable");
      stored = { version: updated.rows[0].version };
      result = { document_id: input.document_id, version: updated.rows[0].version, appended_bytes: appendedBytes, href: `/documents/${input.document_id}` };
      summary = { connection_id: session.connectionId, changed: true, appended_bytes: appendedBytes };
    }
    // Same product event as an owner content save. Telemetry never breaks the write.
    await client.query("SAVEPOINT bot_product_event");
    try {
      await insertProductEvents(client, { userId: session.userId, anonymousId: null,
        events: [{ event: "document_saved", surface: "worker", properties: { document_id: input.document_id, save_kind: "content" } }] });
      await client.query("RELEASE SAVEPOINT bot_product_event");
    } catch {
      await client.query("ROLLBACK TO SAVEPOINT bot_product_event");
      await client.query("RELEASE SAVEPOINT bot_product_event");
    }
    const audit: AuditEntry = {
      result: "success", actorUserId: session.userId, action, targetType: "document",
      targetId: input.document_id, requestId: attemptId, summary,
    } as AuditEntry;
    await recordAudit(client, audit);
    await client.query(
      `INSERT INTO bot_write_receipts (connection_id,request_id,tool,fingerprint,target_id,status,version)
      VALUES ($1::uuid,$2::uuid,$3,$4,$5::bigint,'draft',$6)`,
      [session.connectionId, input.request_id, tool, fingerprint, input.document_id, stored.version],
    );
    signal.throwIfAborted();
    await client.query("RELEASE SAVEPOINT bot_write");
    onAudit?.(audit);
    return result;
  } catch (error) {
    await client.query("ROLLBACK TO SAVEPOINT bot_write");
    await client.query("RELEASE SAVEPOINT bot_write");
    if (error instanceof BotWriteError && error.code === "target_unavailable") {
      signal.throwIfAborted();
      const audit: AuditEntry = {
        actorUserId: session.userId, action, targetType: target.type, targetId: target.id,
        requestId: attemptId, result: "denied",
        summary: { connection_id: session.connectionId, changed: false, reason: "target_unavailable" },
      };
      // Outside the operation savepoint, like runBotWrite: the grant transaction commits this denial.
      await recordAudit(client, audit);
      signal.throwIfAborted();
      onAudit?.(audit);
    }
    throw error;
  }
}
