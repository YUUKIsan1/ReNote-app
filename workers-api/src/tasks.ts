import type { PoolClient, QueryResultRow } from "pg";
import { DocumentNotFoundError, sanitizeSqlLike } from "./documents.ts";
import { emitProductEvent, emitProductEvents, type PendingProductEvent } from "./events.ts";
import { memoReadableSql } from "./memos.ts";
import { calendarDateKey, calendarDayStartUtc, shiftCalendarDate } from "./me.ts";

export class TaskNotFoundError extends Error {
  constructor(id: string) {
    super(`Couldn't find Task with 'id'=${id}`);
    this.name = "TaskNotFoundError";
  }
}

export class AccessibleProjectNotFoundError extends Error {
  constructor() {
    super("プロジェクトが見つかりません。削除済みか、アクセス権がありません。");
    this.name = "AccessibleProjectNotFoundError";
  }
}

export class TaskStatusInvalidError extends Error {
  constructor() {
    super("指定されたステータスには変更できません");
    this.name = "TaskStatusInvalidError";
  }
}

export class TaskStatusOptionInvalidError extends Error {
  constructor() {
    super("指定されたステータスには変更できません");
    this.name = "TaskStatusOptionInvalidError";
  }
}

export class TaskNotWaitingApprovalError extends Error {
  constructor() {
    super("承認待ちのタスクだけ操作できます");
    this.name = "TaskNotWaitingApprovalError";
  }
}

export class TaskRequestError extends Error {}
export class TaskValidationError extends Error {
  details: Record<string, string[]>;
  constructor(message: string, details: Record<string, string[]>) { super(message); this.details = details; }
}
export class TaskRevisionNoteRequiredError extends Error {
  constructor() { super("revision_noteを入力してください"); }
}
export class TaskSectionRevisionRequiredError extends Error {
  constructor() { super("修正対象のセクションを1つ以上選んでください"); }
}
export class TaskDocumentLinkError extends Error {}

export interface TaskDocumentInput { title?: unknown; document_type?: unknown; excerpt?: unknown }

export const TASK_PREVIEW_MODES = new Set(["home", "next_actions", "project_list", "recent_completed"]);
export const HOME_PREVIEW_SOURCES = ["scheduled_today", "chosen_today", "overdue", "in_progress"] as const;
const INCOMPLETE_STATUSES = ["pending", "in_progress", "waiting_approval", "revising", "failed"];
const TASK_STATUSES = new Set(["pending", "in_progress", "waiting_approval", "approved", "revising", "failed"]);

export interface TaskTransitionParams {
  status: string;
  statusOptionId?: string;
  scheduledAt?: string | null;
}

export interface TaskSection { heading: string; status: "ok" | "revising"; revision_note: string | null }
export interface TaskUpdateInput {
  expected_project_id?: unknown;
  title?: unknown; project_id?: unknown; delegation_type?: unknown; time_budget_minutes?: unknown;
  scheduled_at?: unknown; source_memo_text?: unknown; description?: unknown; objective?: unknown;
  expected_output?: unknown; labels?: unknown; checklist?: unknown; external_url?: unknown;
}
export interface TaskCreateInput extends Omit<TaskUpdateInput, "expected_project_id"> {
  status?: unknown;
  status_option_id?: unknown;
}
type TaskRevisionRequest = { kind: "partial"; sections: unknown } | { kind: "whole"; revisionNote: unknown };

export interface TaskListParams {
  today?: boolean;
  status?: string;
  incomplete?: boolean;
  projectId?: string;
  delegationType?: string;
  q?: string;
  preview?: string | null;
  previewPeriod?: "week" | "today";
  previewSources?: string[];
  selectedTaskIds?: string[];
  limit?: number;
  now?: Date;
}

function iso(value: unknown): string | null {
  if (value == null) return null;
  const date = value instanceof Date ? value : new Date(String(value));
  return date.toISOString().replace(/\.\d{3}Z$/, "Z");
}

function statusOption(row: QueryResultRow) {
  if (row.option_id == null) return null;
  return {
    id: String(row.option_id), key: row.option_key, name: row.option_name,
    category: row.option_category, color: row.option_color, position: row.option_position,
    canonical_status: row.option_canonical_status,
  };
}

function taskListPayload(row: QueryResultRow) {
  const sourceMemo = row.source_memo_id != null || String(row.source_memo_text ?? "").length > 0
    ? { id: row.source_memo_id == null ? null : String(row.source_memo_id), memo_text: row.memo_text ?? row.source_memo_text }
    : null;
  return {
    id: String(row.id), title: row.title, status: row.status, status_option: statusOption(row),
    delegation_type: row.delegation_type, revision_count: row.revision_count, board_position: row.board_position,
    time_budget_minutes: row.time_budget_minutes, created_at: iso(row.created_at), scheduled_at: iso(row.scheduled_at),
    approved_at: iso(row.approved_at), project_id: row.project_id == null ? null : String(row.project_id),
    project_name: row.project_name, labels: row.labels, external_url: row.external_url,
    source_memo: sourceMemo,
  };
}

function taskPayload(row: QueryResultRow) {
  return {
    ...taskListPayload(row),
    description: row.description,
    source_memo_text: row.source_memo_text,
    objective: row.objective,
    expected_output: row.expected_output,
    ai_plan: row.ai_plan,
    checklist: row.checklist,
    output_markdown: row.output_markdown,
    sections: row.sections,
  };
}

async function queryRelatedDocuments(client: PoolClient, taskId: string, userId: string, projectId: string | null) {
  // Recheck the task's project in case it moved between the detail and document reads.
  const result = await client.query(
    `SELECT d.id, d.title, d.document_type, d.generated_at, CURRENT_TIMESTAMP AS _read_at
     FROM documents d
     JOIN tasks t ON t.id = d.source_task_id AND d.project_id IS NOT DISTINCT FROM t.project_id
     WHERE t.id = $1::bigint AND d.user_id = $2::bigint AND t.project_id IS NOT DISTINCT FROM $3::bigint
     ORDER BY d.generated_at DESC`,
    [taskId, userId, projectId],
  );
  return result.rows.map((row) => ({
    id: String(row.id),
    title: row.title,
    document_type: row.document_type,
    generated_at: iso(row.generated_at),
  }));
}

export async function queryTaskShow(client: PoolClient, userId: string, taskId: string) {
  if (!/^\d+$/.test(taskId) || BigInt(taskId) <= 0n) {
    throw new TaskNotFoundError(taskId);
  }

  const result = await client.query(
    // Hyperdrive does not invalidate SELECT caches on writes. The STABLE
    // timestamp makes this read uncacheable, including the mutation response.
    // taskPayload explicitly omits the internal column.
    `SELECT t.*, p.name AS project_name, m.memo_text,
      o.id AS option_id, o.key AS option_key, o.name AS option_name, o.category AS option_category,
      o.color AS option_color, o.position AS option_position, o.canonical_status AS option_canonical_status, CURRENT_TIMESTAMP AS _read_at
     FROM tasks t
     LEFT JOIN projects p ON p.id = t.project_id
     LEFT JOIN memos m ON m.id = t.source_memo_id AND ${memoReadableSql("m", "$1")}
     LEFT JOIN project_status_options o ON o.id = t.project_status_option_id
     WHERE t.id = $2::bigint
       AND (
         t.user_id = $1::bigint
         OR EXISTS (
           SELECT 1 FROM projects vis
           LEFT JOIN project_memberships pm ON pm.project_id = vis.id
           WHERE vis.id = t.project_id
             AND (vis.user_id = $1::bigint OR pm.user_id = $1::bigint)
         )
       )
     LIMIT 1`,
    [userId, taskId],
  );
  const row = result.rows[0];
  if (!row) throw new TaskNotFoundError(taskId);

  const relatedDocuments = await queryRelatedDocuments(client, taskId, userId, row.project_id);

  return {
    task: {
      ...taskPayload(row),
      related_documents: relatedDocuments,
    },
  };
}

async function changeTaskStatus(
  client: PoolClient,
  userId: string,
  taskId: string,
  params: TaskTransitionParams,
  requiredCurrentStatus?: string,
  syncProjectStatusOption = false,
  revision?: TaskRevisionRequest,
) {
  await client.query("BEGIN");
  try {
    if (!/^\d+$/.test(taskId) || BigInt(taskId) <= 0n) throw new TaskNotFoundError(taskId);
    const visible = await client.query(
      `SELECT t.id, t.status, t.project_id, t.project_status_option_id
       FROM tasks t
       WHERE t.id = $2::bigint
         AND (
           t.user_id = $1::bigint
           OR EXISTS (
             SELECT 1 FROM projects vis
             LEFT JOIN project_memberships pm ON pm.project_id = vis.id
             WHERE vis.id = t.project_id
               AND (vis.user_id = $1::bigint OR pm.user_id = $1::bigint)
           )
         )
       FOR UPDATE`,
      [userId, taskId],
    );
    const task = visible.rows[0];
    if (!task) throw new TaskNotFoundError(taskId);
    if (requiredCurrentStatus && task.status !== requiredCurrentStatus) {
      throw new TaskNotWaitingApprovalError();
    }

    let sections: TaskSection[] | undefined;
    if (revision?.kind === "partial") {
      if (!Array.isArray(revision.sections)) throw new TaskRequestError("sections must be an array");
      sections = revision.sections.map((raw) => {
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new TaskRequestError("sections must contain objects");
        const item = raw as { heading?: unknown; status?: unknown; revision_note?: unknown };
        const sectionStatus = String(item.status ?? "");
        if (sectionStatus !== "ok" && sectionStatus !== "revising") {
          throw new TaskRequestError("section.status must be ok or revising");
        }
        const note = String(item.revision_note ?? "").trim();
        if (sectionStatus === "revising" && !note) {
          throw new TaskRequestError("revision_note is required for revising sections");
        }
        return { heading: String(item.heading ?? "").trim(), status: sectionStatus, revision_note: sectionStatus === "revising" ? note : null };
      });
      if (!sections.some((section) => section.status === "revising")) throw new TaskSectionRevisionRequiredError();
    } else if (revision?.kind === "whole") {
      if (revision.revisionNote == null || revision.revisionNote === "") {
        throw new TaskRequestError("param is missing or the value is empty: revision_note");
      }
      const note = String(revision.revisionNote).trim();
      if (!note) throw new TaskRevisionNoteRequiredError();
      sections = [{ heading: "(全体)", status: "revising", revision_note: note }];
    }

    let status = params.status;
    let statusOptionId: string | null = null;
    if (params.statusOptionId) {
      const normalizedOptionId = params.statusOptionId.trim();
      if (!/^\d+$/.test(normalizedOptionId) || BigInt(normalizedOptionId) <= 0n) {
        throw new TaskStatusOptionInvalidError();
      }
      const option = await client.query(
        `SELECT id::text, canonical_status
         FROM project_status_options
         WHERE id = $1::bigint AND project_id = $2::bigint
         LIMIT 1`,
        [normalizedOptionId, task.project_id],
      );
      if (!option.rows[0]) throw new TaskStatusOptionInvalidError();
      statusOptionId = option.rows[0].id;
      status = option.rows[0].canonical_status;
    } else if (task.project_id != null) {
      // status だけの遷移（ボードのドラッグ、承認、旧クライアント等）でも
      // project_status_option_id を NULL にせず、遷移先 status の option に揃える。
      // 現在の option が同じ canonical_status なら、そのカスタム option を維持する。
      const option = await client.query(
        `SELECT id::text
         FROM project_status_options
         WHERE project_id = $1::bigint AND canonical_status = $2
         ORDER BY (id = $3::bigint) DESC, position, id
         LIMIT 1`,
        [task.project_id, status, task.project_status_option_id ?? null],
      );
      statusOptionId = option.rows[0]?.id ?? null;
    }
    if (!TASK_STATUSES.has(status)) throw new TaskStatusInvalidError();

    const changeDeadline = params.scheduledAt !== undefined;
    await client.query(revision
      ? `UPDATE tasks
       SET status = $2,
           project_status_option_id = $3::bigint,
           approved_at = NULL,
           sections = $4::jsonb,
           revision_count = revision_count + 1,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = $1::bigint`
      : `UPDATE tasks
       SET status = $2,
           project_status_option_id = $3::bigint,
           ${changeDeadline ? "scheduled_at = $4," : ""}
           approved_at = CASE WHEN $2 = 'approved' THEN CURRENT_TIMESTAMP ELSE NULL END,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = $1::bigint`,
      revision
        ? [taskId, status, statusOptionId, JSON.stringify(sections)]
        : [taskId, status, statusOptionId, ...(changeDeadline ? [params.scheduledAt] : [])],
    );
    if (task.status !== status) {
      await client.query(
        `INSERT INTO task_status_events
           (task_id, event_type, from_status, to_status, created_at, updated_at)
         VALUES ($1::bigint, 'status_changed', $2, $3, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
        [taskId, task.status, status],
      );
    }

    const payload = await queryTaskShow(client, userId, taskId);
    await client.query("COMMIT");
    if (task.status !== status && status === "approved") {
      await emitProductEvent(client, userId, "task_completed", {
        ...(task.project_id == null ? {} : { project_id: String(task.project_id) }),
        task_id: String(taskId),
      });
    }
    return payload;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

export function transitionTask(client: PoolClient, userId: string, taskId: string, params: TaskTransitionParams) {
  return changeTaskStatus(client, userId, taskId, params);
}

export function approveTask(client: PoolClient, userId: string, taskId: string) {
  return changeTaskStatus(client, userId, taskId, { status: "approved" }, "waiting_approval", true);
}

export function partialApproveTask(client: PoolClient, userId: string, taskId: string, sections: unknown) {
  return changeTaskStatus(client, userId, taskId, { status: "revising" }, "waiting_approval", true, { kind: "partial", sections });
}

export function reviseTask(client: PoolClient, userId: string, taskId: string, revisionNote: unknown) {
  return changeTaskStatus(client, userId, taskId, { status: "revising" }, "waiting_approval", true, { kind: "whole", revisionNote });
}

function normalizedList(value: unknown, limit: number, itemLimit: number) {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.map((item) => [...String(item).trim()].slice(0, itemLimit).join("")).filter(Boolean))].slice(0, limit);
}

function normalizedExternalUrl(value: unknown) {
  const externalUrl = String(value ?? "").trim();
  if (!externalUrl) return null;
  try {
    const parsed = new URL(externalUrl);
    if ((parsed.protocol === "http:" || parsed.protocol === "https:") && parsed.hostname) return externalUrl;
    throw new TaskValidationError("External url はhttp(s)の公開URLを指定してください", {
      external_url: ["はhttp(s)の公開URLを指定してください"],
    });
  } catch (error) {
    if (error instanceof TaskValidationError) throw error;
    throw new TaskValidationError("External url は有効なURLを指定してください", {
      external_url: ["は有効なURLを指定してください"],
    });
  }
}

export type CreatedTask = { payload: Awaited<ReturnType<typeof queryTaskShow>>; events: PendingProductEvent[] };

async function initialTaskStatus(client: PoolClient, projectId: string | null, input: TaskCreateInput) {
  const status = input.status ?? "pending";
  if (typeof status !== "string" || !TASK_STATUSES.has(status)) throw new TaskStatusInvalidError();
  const optionId = input.status_option_id;
  if (optionId != null) {
    if (!projectId || typeof optionId !== "string" || !/^[1-9]\d{0,18}$/.test(optionId) || BigInt(optionId) > 9223372036854775807n) {
      throw new TaskStatusOptionInvalidError();
    }
    const { rows } = await client.query(
      `SELECT id::text, canonical_status FROM project_status_options
       WHERE project_id = $1::bigint AND id = $2::bigint FOR SHARE`, [projectId, optionId],
    );
    const option = rows[0];
    if (!option || !TASK_STATUSES.has(option.canonical_status) || (input.status != null && option.canonical_status !== status)) {
      throw new TaskStatusOptionInvalidError();
    }
    return { status: option.canonical_status as string, optionId: option.id as string };
  }

  if (!projectId) return { status, optionId: null };
  const { rows } = await client.query(
    `SELECT id::text FROM project_status_options WHERE project_id = $1::bigint
     AND canonical_status = $2 ORDER BY position, project_status_options.id LIMIT 1 FOR SHARE`, [projectId, status],
  );
  return { status, optionId: rows[0]?.id ?? null };
}

// Serialize the monthly usage rollover for both individual and bulk creation.
export async function prepareTaskUsage(client: PoolClient, userId: string) {
  const userResult = await client.query(
    `SELECT task_usage_count, task_usage_period_start,
       task_usage_period_start = date_trunc('month', CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Tokyo')::date AS period_current
     FROM users WHERE id = $1::bigint FOR UPDATE`, [userId],
  );
  const user = userResult.rows[0];
  if (!user) throw new TaskNotFoundError(userId);
  let usageCount = Number(user.task_usage_count);
  if (!user.period_current) {
    const initial = user.task_usage_period_start == null
      ? await client.query(`SELECT count(*)::int AS count FROM tasks WHERE user_id = $1::bigint
          AND created_at >= date_trunc('month', CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Tokyo') AT TIME ZONE 'Asia/Tokyo'`, [userId])
      : { rows: [{ count: 0 }] };
    usageCount = Number(initial.rows[0]?.count ?? 0);
    await client.query(`UPDATE users SET task_usage_period_start = date_trunc('month', CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Tokyo')::date,
      task_usage_count = $2, updated_at = CURRENT_TIMESTAMP WHERE id = $1::bigint`, [userId, usageCount]);
  }
}

/**
 * Runs the whole create (usage-count update, task + status-event inserts,
 * show query) inside the caller's transaction. Callers that own the
 * transaction — including runIdempotentCreate — must not wrap this in
 * another BEGIN/COMMIT.
 */
export async function createTaskInTransaction(client: PoolClient, userId: string, input: TaskCreateInput): Promise<CreatedTask> {
  await prepareTaskUsage(client, userId);
  const title = String(input.title ?? "").trim();
  if (!title) throw new TaskValidationError("Title can't be blank", { title: ["can't be blank"] });
  const projectId = input.project_id == null || String(input.project_id).trim() === "" ? null : String(input.project_id).trim();
  if (projectId && (!/^\d+$/.test(projectId) || BigInt(projectId) <= 0n)) throw new AccessibleProjectNotFoundError();
  if (projectId) {
    const project = await client.query(`SELECT p.id::text FROM projects p LEFT JOIN project_memberships pm ON pm.project_id = p.id
      WHERE p.id = $2::bigint AND (p.user_id = $1::bigint OR pm.user_id = $1::bigint) LIMIT 1`, [userId, projectId]);
    if (!project.rows[0]) throw new AccessibleProjectNotFoundError();
  }
  const position = projectId
    ? Number((await client.query("SELECT COALESCE(max(board_position) + 1, 0)::int AS next_position FROM tasks WHERE project_id = $1::bigint", [projectId])).rows[0]?.next_position ?? 0)
    : 0;
  const { status, optionId } = await initialTaskStatus(client, projectId, input);
  const delegationType = input.delegation_type == null ? "other" : String(input.delegation_type);
  const timeBudget = input.time_budget_minutes == null ? 30 : Number(input.time_budget_minutes);
  if (!new Set(["research", "draft", "code", "review", "other"]).has(delegationType)) {
    throw new TaskValidationError("Delegation type is not included in the list", { delegation_type: ["is not included in the list"] });
  }
  if (!Number.isFinite(timeBudget) || timeBudget <= 0) {
    throw new TaskValidationError("Time budget minutes must be greater than 0", { time_budget_minutes: ["must be greater than 0"] });
  }
  const externalUrl = normalizedExternalUrl(input.external_url);
  const inserted = await client.query(`INSERT INTO tasks
    (user_id, title, project_id, delegation_type, time_budget_minutes, scheduled_at, source_memo_text,
     description, objective, labels, checklist, expected_output, external_url, status, board_position,
     project_status_option_id, ai_plan, created_at, updated_at)
    VALUES ($1::bigint, $2, $3::bigint, $4, $5, $6, $7, $8, $9, $10::jsonb, $11::jsonb, $12, $13,
     $16, $14, $15::bigint, '[]'::jsonb, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP) RETURNING id::text`, [
    userId, title, projectId, delegationType, timeBudget, input.scheduled_at || null,
    String(input.source_memo_text ?? ""), String(input.description ?? ""), String(input.objective ?? ""),
    JSON.stringify(normalizedList(input.labels, 8, 24)), JSON.stringify(normalizedList(input.checklist, 20, 120)),
    String(input.expected_output ?? ""), externalUrl, position, optionId, status,
  ]);
  const taskId = inserted.rows[0].id;
  // The writer has UPDATE but not INSERT permission on approved_at.
  if (status === "approved") {
    await client.query("UPDATE tasks SET approved_at = CURRENT_TIMESTAMP WHERE id = $1::bigint", [taskId]);
  }
  await client.query(`INSERT INTO task_status_events (task_id, event_type, to_status, created_at, updated_at)
    VALUES ($1::bigint, 'created', $2, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`, [taskId, status]);
  await client.query("UPDATE users SET task_usage_count = task_usage_count + 1, updated_at = CURRENT_TIMESTAMP WHERE id = $1::bigint", [userId]);
  const payload = await queryTaskShow(client, userId, taskId);
  const properties = { ...(projectId ? { project_id: projectId } : {}), task_id: String(taskId) };
  const events: PendingProductEvent[] = [{ name: "next_action_set", properties }];
  if (status === "approved") events.push({ name: "task_completed", properties });
  return { payload, events };
}

export async function createTask(client: PoolClient, userId: string, input: TaskCreateInput) {
  await client.query("BEGIN");
  try {
    const { payload, events } = await createTaskInTransaction(client, userId, input);
    await client.query("COMMIT");
    await emitProductEvents(client, userId, events);
    return payload;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

function timelineDeadline(value: unknown) {
  if (value === "" || value === null) return null;
  if (typeof value === "string" && /^\d{4}-/.test(value) && !value.startsWith("0000") && Number.isFinite(Date.parse(value))) {
    const utc = new Date(value).toISOString();
    if (value === utc || value === utc.replace(".000Z", "Z")) return value;
  }
  throw new TaskRequestError("期限に有効なUTC日時を指定してください");
}

export async function updateTask(client: PoolClient, userId: string, taskId: string, input: TaskUpdateInput) {
  await client.query("BEGIN");
  try {
    if (!/^\d+$/.test(taskId) || BigInt(taskId) <= 0n) throw new TaskNotFoundError(taskId);
    const has = (key: keyof TaskUpdateInput) => Object.prototype.hasOwnProperty.call(input, key);
    const guarded = has("expected_project_id");
    const expected = input.expected_project_id;
    if (guarded && (typeof expected !== "string" || !/^[1-9]\d{0,18}$/.test(expected))) {
      throw new TaskRequestError("expected_project_id must be a positive project ID");
    }
    // A timeline edit requires current project access even for the task author.
    // Ordinary task edits retain the existing author-or-project authorization.
    const visible = await client.query(`SELECT t.id, t.status, t.project_id, t.project_status_option_id FROM tasks t
      WHERE t.id = $2::bigint AND ((NOT $3::boolean AND t.user_id = $1::bigint) OR EXISTS (SELECT 1 FROM projects vis
        LEFT JOIN project_memberships pm ON pm.project_id = vis.id WHERE vis.id = t.project_id
        AND (vis.user_id = $1::bigint OR pm.user_id = $1::bigint))) FOR UPDATE`, [userId, taskId, guarded]);
    const task = visible.rows[0];
    // Compare the locked row before considering any move or deadline change.
    if (!task || (guarded && String(task.project_id) !== expected)) throw new TaskNotFoundError(taskId);

    if (guarded) {
      // Timeline edits never load the task detail, its source memo or related documents.
      if (!has("scheduled_at") || Object.keys(input).some(key => key !== "expected_project_id" && key !== "scheduled_at")) {
        throw new TaskRequestError("タイムラインでは期限だけを変更できます");
      }
      const { rows } = await client.query(`UPDATE tasks SET scheduled_at = $2, updated_at = CURRENT_TIMESTAMP
        WHERE id = $1::bigint RETURNING id, project_id, scheduled_at AT TIME ZONE 'UTC' AS scheduled_at`,
        [taskId, timelineDeadline(input.scheduled_at)]);
      const saved = rows[0];
      if (!saved) throw new TaskNotFoundError(taskId);
      const deadline = {
        id: String(saved.id), project_id: String(saved.project_id),
        scheduled_at: saved.scheduled_at == null ? null : new Date(saved.scheduled_at).toISOString(),
      };
      await client.query("COMMIT");
      return { task: deadline };
    }

    const assignments: string[] = [];
    const values: unknown[] = [taskId];
    const set = (column: string, value: unknown, cast = "") => {
      values.push(value); assignments.push(`${column} = $${values.length}${cast}`);
    };
    if (has("project_id")) {
      const projectId = input.project_id == null || String(input.project_id).trim() === "" ? null : String(input.project_id).trim();
      if (projectId && (!/^\d+$/.test(projectId) || BigInt(projectId) <= 0n)) throw new AccessibleProjectNotFoundError();
      if (projectId) {
        const project = await client.query(`SELECT p.id::text FROM projects p LEFT JOIN project_memberships pm ON pm.project_id = p.id
          WHERE p.id = $2::bigint AND (p.user_id = $1::bigint OR pm.user_id = $1::bigint) LIMIT 1`, [userId, projectId]);
        if (!project.rows[0]) throw new AccessibleProjectNotFoundError();
      }
      if (projectId !== (task.project_id == null ? null : String(task.project_id))) {
        set("project_id", projectId, "::bigint");
        const optionId = projectId ? (await client.query(`SELECT id::text FROM project_status_options WHERE project_id = $1::bigint
          AND canonical_status = $2 ORDER BY position, id LIMIT 1`, [projectId, task.status])).rows[0]?.id ?? null : null;
        set("project_status_option_id", optionId, "::bigint");
      }
    }
    if (has("title")) {
      const title = String(input.title ?? "").trim();
      if (!title) throw new TaskValidationError("Title can't be blank", { title: ["can't be blank"] });
      set("title", title);
    }
    if (has("delegation_type")) {
      const value = String(input.delegation_type ?? "");
      if (!new Set(["research", "draft", "code", "review", "other"]).has(value)) throw new TaskValidationError("Delegation type is not included in the list", { delegation_type: ["is not included in the list"] });
      set("delegation_type", value);
    }
    if (has("time_budget_minutes")) {
      const value = Number(input.time_budget_minutes);
      if (!Number.isFinite(value) || value <= 0) throw new TaskValidationError("Time budget minutes must be greater than 0", { time_budget_minutes: ["must be greater than 0"] });
      set("time_budget_minutes", value);
    }
    if (has("scheduled_at")) set("scheduled_at", input.scheduled_at == null || String(input.scheduled_at).trim() === "" ? null : input.scheduled_at);
    if (has("source_memo_text") && input.source_memo_text) {
      const protectedSource = await client.query(`SELECT 1 FROM tasks t JOIN memos m ON m.id=t.source_memo_id
        WHERE t.id=$1 AND m.protection_enabled`, [taskId]);
      if (protectedSource.rows.length) throw new TaskNotFoundError(taskId);
    }
    for (const [key, column] of [["source_memo_text", "source_memo_text"], ["description", "description"], ["objective", "objective"], ["expected_output", "expected_output"]] as const) {
      if (has(key)) set(column, String(input[key] ?? ""));
    }
    if (has("labels") && Array.isArray(input.labels)) set("labels", JSON.stringify(normalizedList(input.labels, 8, 24)), "::jsonb");
    if (has("checklist") && Array.isArray(input.checklist)) set("checklist", JSON.stringify(normalizedList(input.checklist, 20, 120)), "::jsonb");
    if (has("external_url")) set("external_url", normalizedExternalUrl(input.external_url));
    if (assignments.length) {
      assignments.push("updated_at = CURRENT_TIMESTAMP");
      await client.query(`UPDATE tasks SET ${assignments.join(", ")} WHERE id = $1::bigint`, values);
    }
    const payload = await queryTaskShow(client, userId, taskId);
    await client.query("COMMIT");
    return payload;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

export async function deleteTask(client: PoolClient, userId: string, taskId: string) {
  await client.query("BEGIN");
  try {
    if (!/^\d+$/.test(taskId) || BigInt(taskId) <= 0n) throw new TaskNotFoundError(taskId);
    const visible = await client.query(`SELECT t.id FROM tasks t WHERE t.id = $2::bigint AND (
      t.user_id = $1::bigint OR EXISTS (SELECT 1 FROM projects vis LEFT JOIN project_memberships pm ON pm.project_id = vis.id
        WHERE vis.id = t.project_id AND (vis.user_id = $1::bigint OR pm.user_id = $1::bigint))) FOR UPDATE`, [userId, taskId]);
    if (!visible.rows[0]) throw new TaskNotFoundError(taskId);
    await client.query("UPDATE documents SET source_task_id = NULL, updated_at = CURRENT_TIMESTAMP WHERE source_task_id = $1::bigint", [taskId]);
    await client.query("UPDATE focus_sessions SET task_id = NULL, updated_at = CURRENT_TIMESTAMP WHERE task_id = $1::bigint", [taskId]);
    await client.query("DELETE FROM task_status_events WHERE task_id = $1::bigint", [taskId]);
    await client.query("DELETE FROM tasks WHERE id = $1::bigint", [taskId]);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

const DOCUMENT_TYPES = new Set(["research", "draft", "code", "review"]);
const DELEGATION_DOCUMENT_TYPE: Record<string, string> = { research: "research", draft: "draft", code: "code", review: "review", other: "draft" };

async function visibleTaskForDocumentWrite(client: PoolClient, userId: string, taskId: string) {
  if (!/^\d+$/.test(taskId) || BigInt(taskId) <= 0n) throw new TaskNotFoundError(taskId);
  const result = await client.query(`SELECT t.id::text, t.user_id::text, t.title, t.project_id::text, t.delegation_type
    FROM tasks t WHERE t.id = $2::bigint AND (t.user_id = $1::bigint OR EXISTS (
      SELECT 1 FROM project_memberships pm WHERE pm.project_id = t.project_id AND pm.user_id = $1::bigint
    )) FOR UPDATE`, [userId, taskId]);
  if (!result.rows[0]) throw new TaskNotFoundError(taskId);
  return result.rows[0];
}

function linkedDocumentPayload(row: QueryResultRow, task: QueryResultRow) {
  return {
    id: String(row.id), title: row.title, document_type: row.document_type, excerpt: row.excerpt,
    generated_at: iso(row.generated_at), project: task.project_id == null ? null : { id: String(task.project_id), name: row.project_name },
    source_task: { id: String(task.id), title: task.title, status: row.task_status, delegation_type: task.delegation_type, approved_at: iso(row.task_approved_at) },
    body: row.excerpt,
  };
}

export async function createTaskDocument(client: PoolClient, userId: string, taskId: string, input: TaskDocumentInput) {
  await client.query("BEGIN");
  try {
    const task = await visibleTaskForDocumentWrite(client, userId, taskId);
    const title = String(input.title ?? "").trim() || String(task.title).trim();
    if (!title) throw new TaskDocumentLinkError("タイトルを入力してください");
    const type = input.document_type == null || String(input.document_type).trim() === "" ? DELEGATION_DOCUMENT_TYPE[task.delegation_type] ?? "draft" : String(input.document_type);
    if (!DOCUMENT_TYPES.has(type)) throw new TaskDocumentLinkError("document_typeが不正です");
    const inserted = await client.query(`INSERT INTO documents
      (user_id, title, document_type, document_kind, post_format, excerpt, project_id, source_task_id, generated_at, created_at, updated_at)
      VALUES ($1::bigint, $2, $3, 'knowledge', 'article', $4, $5::bigint, $6::bigint, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
      RETURNING id::text, title, document_type, excerpt, generated_at`, [task.user_id, title, type, String(input.excerpt ?? ""), task.project_id, taskId]);
    const detail = await client.query("SELECT p.name AS project_name, t.status AS task_status, t.approved_at AS task_approved_at FROM tasks t LEFT JOIN projects p ON p.id = t.project_id WHERE t.id = $1::bigint", [taskId]);
    const payload = await queryTaskShow(client, userId, taskId);
    await client.query("COMMIT");
    await emitProductEvent(client, userId, "document_saved", {
      ...(task.project_id == null ? {} : { project_id: String(task.project_id) }),
      document_id: String(inserted.rows[0].id),
      save_kind: "content",
    });
    return { document: linkedDocumentPayload({ ...inserted.rows[0], ...detail.rows[0] }, task), task: payload.task };
  } catch (error) { await client.query("ROLLBACK"); throw error; }
}

export async function linkTaskDocument(client: PoolClient, userId: string, taskId: string, documentId: string) {
  await client.query("BEGIN");
  try {
    const task = await visibleTaskForDocumentWrite(client, userId, taskId);
    const found = await client.query("SELECT id::text, project_id::text, source_task_id::text FROM documents WHERE id = $2::bigint AND user_id = $1::bigint FOR UPDATE", [userId, documentId]);
    const document = found.rows[0];
    if (!document) throw new DocumentNotFoundError(documentId);
    if (document.source_task_id && document.source_task_id !== taskId) throw new TaskDocumentLinkError("別のタスクに紐づいているドキュメントは付け替えできません");
    if (document.project_id && document.project_id !== task.project_id) throw new TaskDocumentLinkError("同じプロジェクトのドキュメントだけ紐づけできます");
    await client.query("UPDATE documents SET source_task_id = $2::bigint, project_id = COALESCE(project_id, $3::bigint), updated_at = CURRENT_TIMESTAMP WHERE id = $1::bigint", [documentId, taskId, task.project_id]);
    const payload = await queryTaskShow(client, userId, taskId); await client.query("COMMIT"); return payload;
  } catch (error) { await client.query("ROLLBACK"); throw error; }
}

export async function unlinkTaskDocument(client: PoolClient, userId: string, taskId: string, documentId: string) {
  await client.query("BEGIN");
  try {
    await visibleTaskForDocumentWrite(client, userId, taskId);
    const updated = await client.query("UPDATE documents SET source_task_id = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = $1::bigint AND source_task_id = $2::bigint RETURNING id", [documentId, taskId]);
    if (!updated.rows[0]) throw new DocumentNotFoundError(documentId);
    const payload = await queryTaskShow(client, userId, taskId); await client.query("COMMIT"); return payload;
  } catch (error) { await client.query("ROLLBACK"); throw error; }
}

function tokyoDayBounds(now: Date) {
  const key = calendarDateKey(now);
  return {
    start: calendarDayStartUtc(key),
    end: calendarDayStartUtc(shiftCalendarDate(key, 1)),
  };
}

function tokyoWeekStart(now: Date) {
  const start = calendarDayStartUtc(calendarDateKey(now));
  const weekday = new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Tokyo", weekday: "short" }).format(start);
  const fromMonday: Record<string, number> = { Mon: 0, Tue: 1, Wed: 2, Thu: 3, Fri: 4, Sat: 5, Sun: 6 };
  return new Date(start.getTime() - (fromMonday[weekday] ?? 0) * 24 * 60 * 60 * 1000);
}

function numericIds(values: string[] | undefined) {
  return [...new Set((values ?? []).map((value) => value.trim()).filter(Boolean))].slice(0, 5).filter((value) => /^\d+$/.test(value));
}

export async function queryTasks(client: PoolClient, userId: string, params: TaskListParams) {
  const projectId = params.projectId?.trim() || undefined;
  if (projectId) {
    if (!/^\d+$/.test(projectId) || BigInt(projectId) <= 0n) {
      throw new AccessibleProjectNotFoundError();
    }
    const visible = await client.query(
      `SELECT vis.id FROM projects vis
       LEFT JOIN project_memberships pm ON pm.project_id = vis.id
       WHERE vis.id = $1::bigint AND (vis.user_id = $2::bigint OR pm.user_id = $2::bigint)
       LIMIT 1`,
      [projectId, userId],
    );
    if (!visible.rows[0]) throw new AccessibleProjectNotFoundError();
  }

  const now = params.now ?? new Date();
  const { start: dayStart, end: dayEnd } = tokyoDayBounds(now);
  const preview = params.preview && TASK_PREVIEW_MODES.has(params.preview) ? params.preview : null;
  const sources = (params.previewSources ?? []).filter((source) => (HOME_PREVIEW_SOURCES as readonly string[]).includes(source));
  const homeSources = sources.length ? sources : [...HOME_PREVIEW_SOURCES];
  const selectedIds = numericIds(params.selectedTaskIds);
  const values: unknown[] = [userId];
  const filters: string[] = [`(
         t.user_id = $1::bigint
         OR EXISTS (
           SELECT 1 FROM projects vis
           LEFT JOIN project_memberships pm ON pm.project_id = vis.id
           WHERE vis.id = t.project_id
             AND (vis.user_id = $1::bigint OR pm.user_id = $1::bigint)
         )
       )`];

  const push = (value: unknown) => {
    values.push(value);
    return `$${values.length}`;
  };

  if (params.today) {
    const start = push(dayStart);
    const end = push(dayEnd);
    filters.push(`(
      (t.scheduled_at >= ${start} AND t.scheduled_at < ${end})
      OR (t.created_at >= ${start} AND t.created_at < ${end})
      OR (t.approved_at >= ${start} AND t.approved_at < ${end})
    )`);
  }
  if (params.status?.trim()) filters.push(`t.status = ${push(params.status)}`);
  if (params.incomplete) filters.push(`t.status = ANY(${push(INCOMPLETE_STATUSES)}::text[])`);
  if (projectId) filters.push(`t.project_id = ${push(projectId)}::bigint`);
  if (params.delegationType?.trim()) filters.push(`t.delegation_type = ${push(params.delegationType)}`);
  if (params.q?.trim()) {
    const pattern = push(`%${sanitizeSqlLike(params.q.trim())}%`);
    filters.push(`(t.title ILIKE ${pattern} OR t.source_memo_text ILIKE ${pattern} OR p.name ILIKE ${pattern} OR m.memo_text ILIKE ${pattern})`);
  }
  if (preview === "project_list") filters.push("t.project_id IS NOT NULL");
  if (preview === "recent_completed") filters.push("t.approved_at IS NOT NULL");

  if (preview === "home" && params.previewPeriod === "week") {
    const weekStart = tokyoWeekStart(now);
    const start = push(weekStart);
    const end = push(new Date(weekStart.getTime() + 7 * 24 * 60 * 60 * 1000));
    filters.push(`t.scheduled_at >= ${start} AND t.scheduled_at < ${end}`);
  } else if (preview === "home") {
    const clauses: string[] = [];
    if (homeSources.includes("scheduled_today")) {
      const start = push(dayStart);
      const end = push(dayEnd);
      clauses.push(`(t.scheduled_at >= ${start} AND t.scheduled_at < ${end})`);
    }
    if (homeSources.includes("chosen_today") && selectedIds.length) {
      clauses.push(`t.id = ANY(${push(selectedIds)}::bigint[])`);
    }
    if (homeSources.includes("overdue")) {
      clauses.push(`t.scheduled_at < ${push(dayStart)}`);
    }
    if (homeSources.includes("in_progress")) {
      clauses.push("t.status = 'in_progress'");
    }
    filters.push(clauses.length ? `(${clauses.join(" OR ")})` : "FALSE");
  }

  const order: string[] = [];
  if (preview === "home" && params.previewPeriod === "week") {
    order.push("t.scheduled_at ASC", "t.created_at DESC");
  } else if (preview === "home") {
    if (selectedIds.length) order.push(`CASE WHEN t.id = ANY(${push(selectedIds)}::bigint[]) THEN 0 ELSE 1 END ASC`);
    const start = push(dayStart);
    const end = push(dayEnd);
    order.push(`CASE WHEN t.scheduled_at >= ${start} AND t.scheduled_at < ${end} THEN 0 WHEN t.scheduled_at < ${start} THEN 1 WHEN t.status = 'in_progress' THEN 2 ELSE 3 END ASC`);
    order.push("t.created_at DESC");
  } else if (preview === "next_actions") {
    const start = push(dayStart);
    const end = push(dayEnd);
    order.push(`CASE WHEN t.scheduled_at >= ${start} AND t.scheduled_at < ${end} THEN 0 WHEN t.scheduled_at < ${start} THEN 1 WHEN t.status = 'in_progress' THEN 2 ELSE 3 END ASC`);
    order.push("t.created_at DESC");
  } else if (preview === "project_list") {
    const start = push(dayStart);
    const end = push(dayEnd);
    order.push("t.project_id ASC");
    order.push(`CASE WHEN t.scheduled_at >= ${start} AND t.scheduled_at < ${end} THEN 0 WHEN t.scheduled_at < ${start} THEN 1 WHEN t.status = 'in_progress' THEN 2 ELSE 3 END ASC`);
    order.push("t.created_at DESC");
  } else if (preview === "recent_completed") {
    order.push("t.approved_at DESC", "t.created_at DESC");
  } else {
    order.push("t.created_at DESC");
  }

  const distinct = preview === "project_list" ? "DISTINCT ON (t.project_id) " : "";
  const limit = params.limit == null ? "" : ` LIMIT ${push(params.limit)}`;
  const result = await client.query(
    `SELECT ${distinct}t.*, p.name AS project_name, m.memo_text,
      o.id AS option_id, o.key AS option_key, o.name AS option_name, o.category AS option_category,
      o.color AS option_color, o.position AS option_position, o.canonical_status AS option_canonical_status, CURRENT_TIMESTAMP AS _read_at
     FROM tasks t
     LEFT JOIN projects p ON p.id = t.project_id
     LEFT JOIN memos m ON m.id = t.source_memo_id AND ${memoReadableSql("m", "$1")}
     LEFT JOIN project_status_options o ON o.id = t.project_status_option_id
     WHERE ${filters.join(" AND ")}
     ORDER BY ${order.join(", ")}${limit}`,
    values,
  );
  return { tasks: result.rows.map(taskListPayload) };
}
