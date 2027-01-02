import { encodeCursor, type Cursor } from "./cursor.ts";
import { protectionExpiry, requireProtectionAccess, type ProtectionAccess } from "./content-protection.ts";
import { CONTENT_KEY_VERSION, decryptContent, encryptContent } from "./content-protection-codec.ts";
import type { PoolClient, QueryResultRow } from "pg";
import { emitProductEvent } from "./events.ts";

export class MemoNotFoundError extends Error {
  constructor(id: string) { super(`Couldn't find Memo with 'id'=${id}`); this.name = "MemoNotFoundError"; }
}
export class MemoValidationError extends Error {}

function iso(value: unknown) {
  return (value instanceof Date ? value : new Date(String(value))).toISOString().replace(/\.\d{3}Z$/, "Z");
}

function presentJson(value: unknown) {
  return value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).length > 0 ? value : null;
}

type MemoSuggestion = {
  suggested_title: string; suggested_delegation_type: string; suggested_time_budget: number;
  proposal_text: string; objective: string; expected_output: string; ai_plan: string[]; checklist: string[];
};

function buildSuggestion(text: string): MemoSuggestion {
  const title = [...text].slice(0, 36).join("") || "委託メモ";
  return {
    suggested_title: title, suggested_delegation_type: "other", suggested_time_budget: 30,
    proposal_text: "メモをもとにした委託の下書きです。内容を確認して委託を作成してください。",
    objective: "メモの内容を確認・整理し、次の作業に進める。",
    expected_output: "メモの要点と次のアクションが確認できる成果物。",
    ai_plan: ["メモの内容を確認する", "不足している前提を補う", "成果物の形にまとめる"],
    checklist: ["目的が明確か", "期待アウトプットが確認できるか", "不要な前提を増やしていないか"],
  };
}

function payload(row: QueryResultRow, currentUserId: string) {
  const privateDetails = row.personally_visible === true;
  return {
    id: String(row.id), memo_text: row.protection_enabled ? row.protection_label : row.memo_text,
    ...(row.protection_enabled ? { protection_enabled: true, protection_label: row.protection_label, locked: true } : {}),
    status: row.status, created_at: iso(row.created_at),
    project_name: privateDetails ? row.project_name : null,
    project_id: privateDetails && row.project_id != null ? String(row.project_id) : null,
    ai_suggestion: privateDetails ? presentJson(row.ai_suggestion) : null,
    is_shared: String(row.user_id) !== currentUserId, can_comment: privateDetails && !row.calendar_linked && !row.protection_enabled,
    owner: {
      id: String(row.user_id), username: row.username, public_id: row.public_id,
      display_name: row.display_name, initials: [...String(row.username ?? "")].slice(0, 2).join("").toUpperCase() || "U",
    },
    channels: row.calendar_linked ? [] : row.channels ?? [],
  };
}

// Row JSON treats absent fields as NULL during a rolling deploy against the
// old schema. Only legacy paths need this predicate. Calendar reads use indexes.
export function nonCalendarMemoSql(alias: string) {
  return `(to_jsonb(${alias})->>'calendar_list_id' IS NULL AND to_jsonb(${alias})->>'calendar_event_id' IS NULL)`;
}

const CHANNELS_SQL = `COALESCE((SELECT jsonb_agg(jsonb_build_object(
  'id', c.id, 'name', c.name, 'slug', c.slug, 'color', c.color) ORDER BY c.position, c.created_at)
  FROM memo_channels visible_mc JOIN channels c ON c.id = visible_mc.channel_id
  WHERE visible_mc.memo_id = m.id AND visible_mc.source IN ('user', 'ai_approved')
    AND (c.user_id = $1::bigint OR EXISTS (
      SELECT 1 FROM channel_memberships cm WHERE cm.channel_id = c.id AND cm.user_id = $1::bigint
    ))), '[]'::jsonb) AS channels`;

const BASE_SELECT = `SELECT m.id, m.memo_text, m.status, m.created_at, m.project_id, m.ai_suggestion, m.user_id, m.protection_enabled, m.protection_label,
  u.username, u.public_id, u.display_name, p.name AS project_name, NOT ${nonCalendarMemoSql("m")} AS calendar_linked,`;

// Read permission for a memo row from the requesting user's perspective:
// memo owner, a memo_shares recipient, or owner/member of a channel the memo
// was shared to with a user/ai_approved source. Any query that surfaces memo
// content to a user (e.g. tasks joining their source memo) must gate on this
// same rule, matching queryMemoShow's WHERE clause.
export function memoReadableSql(memoAlias: string, userParam: string): string {
  return `(${memoAlias}.user_id = ${userParam}::bigint
    OR (NOT ${memoAlias}.protection_enabled AND ${nonCalendarMemoSql(memoAlias)} AND (EXISTS (SELECT 1 FROM memo_shares ms WHERE ms.memo_id = ${memoAlias}.id AND ms.user_id = ${userParam}::bigint)
    OR EXISTS (SELECT 1 FROM memo_channels mc JOIN channels c ON c.id = mc.channel_id
      WHERE mc.memo_id = ${memoAlias}.id AND mc.source IN ('user', 'ai_approved')
        AND (c.user_id = ${userParam}::bigint OR EXISTS (
          SELECT 1 FROM channel_memberships cm WHERE cm.channel_id = c.id AND cm.user_id = ${userParam}::bigint
        ))))))`;
}

export const memoListReadableSql = `(m.user_id = $1::bigint OR EXISTS (
      SELECT 1 FROM memo_shares ms WHERE ms.memo_id = m.id AND ms.user_id = $1::bigint
        AND NOT m.protection_enabled AND ${nonCalendarMemoSql("m")}
    ))`;

export type MemoListOptions = { q?: string; limit?: number; cursor?: Cursor; quick?: boolean };

export async function queryMemos(client: PoolClient, userId: string, options: MemoListOptions) {
  // Pre-pagination clients filter the full result locally. LIMIT NULL retains that contract.
  const paged = options.quick || options.cursor || options.limit !== undefined;
  const limit = paged ? Math.min(50, options.limit ?? 50) : null;
  const visibility = options.quick ? "m.user_id = $1::bigint AND m.status = 'stored'" : memoListReadableSql;
  const q = options.q?.trim().replace(/[\\%_]/g, "\\$&") || null;
  const values = [userId, q, limit];
  if (options.cursor) values.push(options.cursor.timestamp, options.cursor.id);
  const result = await client.query(`${BASE_SELECT} TRUE AS personally_visible, ${CHANNELS_SQL},
      to_char(m.created_at, 'YYYY-MM-DD"T"HH24:MI:SS.US') || 'Z' AS cursor_created_at
    FROM memos m JOIN users u ON u.id = m.user_id LEFT JOIN projects p ON p.id = m.project_id
    WHERE ${visibility} AND ($2::text IS NULL OR (CASE WHEN m.protection_enabled THEN m.protection_label ELSE m.memo_text END) ILIKE '%' || $2 || '%' ESCAPE '\\'
      ${options.quick ? "" : "OR NOT m.protection_enabled AND p.name ILIKE '%' || $2 || '%' ESCAPE '\\'"})
      ${options.cursor ? "AND (m.created_at, m.id) < ($4::timestamp, $5::bigint)" : ""}
    ORDER BY m.created_at DESC, m.id DESC LIMIT ($3::integer + 1)`, values);
  if (limit === null) return { memos: result.rows.map(row => payload(row, userId)) };
  const rows = result.rows.slice(0, limit);
  const last = rows.at(-1);
  return {
    memos: rows.map((row) => payload(row, userId)),
    next_cursor: result.rows.length > limit && last ? encodeCursor(last.cursor_created_at, String(last.id)) : null,
  };
}

export async function queryMemoShow(client: PoolClient, userId: string, id: string, access?: ProtectionAccess) {
  const result = await client.query(`${BASE_SELECT} m.memo_text_ciphertext, m.protection_key_version,
    (m.user_id = $1::bigint OR EXISTS (
      SELECT 1 FROM memo_shares ms WHERE ms.memo_id = m.id AND ms.user_id = $1::bigint
    )) AS personally_visible, ${CHANNELS_SQL}
    FROM memos m JOIN users u ON u.id = m.user_id LEFT JOIN projects p ON p.id = m.project_id
    WHERE m.id = $2::bigint AND ${memoReadableSql("m", "$1")} LIMIT 1`, [userId, id]);
  if (!result.rows[0]) throw new MemoNotFoundError(id);
  const row = result.rows[0];
  const memo = payload(row, userId);
  const expires = protectionExpiry(access);
  if (!row.protection_enabled || !expires || memo.is_shared) return { memo };
  const text = await decryptContent(access?.secret, { kind: "memo", userId, id: String(row.id) },
    row.memo_text_ciphertext, row.protection_key_version);
  return { memo: { ...memo, memo_text: text, locked: false, unlocked_until: expires } };
}

/**
 * Inserts the memo (and channel links) inside the caller's transaction and
 * returns the new id. Callers that own the transaction — including
 * runIdempotentCreate — must not wrap this in another BEGIN/COMMIT.
 */
export async function createMemoInTransaction(client: PoolClient, userId: string, input: { memo_text?: unknown; mode?: unknown; project_id?: unknown; channel_ids?: unknown }): Promise<string> {
  const text = typeof input.memo_text === "string" ? input.memo_text.trim() : "";
  if (!text) throw new MemoValidationError("Memo text can't be blank");
  const projectId = input.project_id == null || String(input.project_id).trim() === "" ? null : String(input.project_id);
  const channelIds = Array.isArray(input.channel_ids) ? [...new Set(input.channel_ids.map(String).filter((id) => /^\d+$/.test(id)))] : [];
  const delegated = input.mode === "delegate";
  const suggestion = delegated ? buildSuggestion(text) : {};
  if (projectId) {
    const project = await client.query("SELECT id FROM projects WHERE id = $1::bigint AND user_id = $2::bigint", [projectId, userId]);
    if (!project.rows[0]) throw new MemoNotFoundError(projectId);
  }
  const result = await client.query(`INSERT INTO memos (user_id, memo_text, status, ai_suggestion, project_id, created_at, updated_at)
    VALUES ($1::bigint, $2, $3, $4::jsonb, $5::bigint, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP) RETURNING id::text`,
  [userId, text, delegated ? "suggested" : "stored", JSON.stringify(suggestion), projectId]);
  const id = result.rows[0].id;
  if (channelIds.length) await client.query(`INSERT INTO memo_channels (memo_id, channel_id, source, created_at, updated_at)
    SELECT $1::bigint, c.id, 'user', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP FROM channels c
    WHERE c.id = ANY($2::bigint[]) AND (c.user_id = $3::bigint OR EXISTS
      (SELECT 1 FROM channel_memberships cm WHERE cm.channel_id = c.id AND cm.user_id = $3::bigint))`, [id, channelIds, userId]);
  return id;
}

export async function createMemo(client: PoolClient, userId: string, input: { memo_text?: unknown; mode?: unknown; project_id?: unknown; channel_ids?: unknown }) {
  await client.query("BEGIN");
  try {
    const id = await createMemoInTransaction(client, userId, input);
    await client.query("COMMIT");
    const memo = await queryMemoShow(client, userId, id);
    await emitProductEvent(client, userId, "memo_captured", { memo_id: String(id) });
    return memo;
  } catch (error) { await client.query("ROLLBACK"); throw error; }
}

export async function updateMemo(client: PoolClient, userId: string, id: string, input: { memo_text?: unknown; project_id?: unknown }, access?: ProtectionAccess) {
  const text = typeof input.memo_text === "string" ? input.memo_text.trim() : "";
  if (!text) throw new MemoValidationError("Memo text can't be blank");
  if (Object.hasOwn(input, "calendar_list_id") || Object.hasOwn(input, "calendar_event_id")) throw new MemoNotFoundError(id);
  const projectSpecified = Object.hasOwn(input, "project_id");
  const projectId = !projectSpecified || input.project_id == null || String(input.project_id).trim() === ""
    ? null
    : String(input.project_id);
  if (projectSpecified && projectId) {
    const project = await client.query("SELECT id FROM projects WHERE id = $1::bigint AND user_id = $2::bigint", [projectId, userId]);
    if (!project.rows[0]) throw new MemoNotFoundError(id);
  }
  await client.query("BEGIN");
  try {
    const { rows: [row] } = await client.query(
      "SELECT id::text, protection_enabled FROM memos WHERE id=$1 AND user_id=$2 FOR UPDATE", [id, userId]);
    if (!row) throw new MemoNotFoundError(id);
    if (row.protection_enabled) requireProtectionAccess(access);
    const body = row.protection_enabled
      ? await encryptContent(access?.secret, { kind: "memo", userId, id: String(row.id) }, text) : text;
    const assignment = row.protection_enabled
      ? `memo_text_ciphertext = $3, protection_key_version = ${CONTENT_KEY_VERSION}` : "memo_text = $3";
    const result = await client.query(`UPDATE memos SET ${assignment}, project_id = CASE WHEN $4::boolean THEN $5::bigint ELSE project_id END, updated_at = CURRENT_TIMESTAMP
      WHERE id = $1::bigint AND user_id = $2::bigint AND (NOT $4::boolean OR ${nonCalendarMemoSql("memos")}) RETURNING id`, [id, userId, body, projectSpecified, projectId]);
    if (!result.rows[0]) throw new MemoNotFoundError(id);
    const response = await queryMemoShow(client, userId, id, access);
    await client.query("COMMIT");
    return response;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

export async function deleteMemo(client: PoolClient, userId: string, id: string, access?: ProtectionAccess) {
  await client.query("BEGIN");
  try {
    const owned = await client.query(
      "SELECT id, protection_enabled FROM memos WHERE id = $1::bigint AND user_id = $2::bigint FOR UPDATE",
      [id, userId],
    );
    if (!owned.rows[0]) throw new MemoNotFoundError(id);
    if (owned.rows[0].protection_enabled) requireProtectionAccess(access);
    await client.query("UPDATE tasks SET source_memo_id = NULL, source_memo_text_redacted = false WHERE source_memo_id = $1::bigint", [id]);
    await client.query("DELETE FROM memo_channels WHERE memo_id = $1::bigint", [id]);
    await client.query("DELETE FROM channel_suggestion_rejections WHERE memo_id = $1::bigint", [id]);
    await client.query("DELETE FROM memo_comments WHERE memo_id = $1::bigint", [id]);
    await client.query("DELETE FROM memo_shares WHERE memo_id = $1::bigint", [id]);
    await client.query("DELETE FROM memos WHERE id = $1::bigint", [id]);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

export async function delegateMemo(client: PoolClient, userId: string, id: string) {
  await client.query("BEGIN");
  try {
    const memoResult = await client.query(`SELECT id::text, memo_text, project_id::text, ai_suggestion
      FROM memos WHERE id = $1::bigint AND user_id = $2::bigint AND NOT protection_enabled AND ${nonCalendarMemoSql("memos")} FOR UPDATE`, [id, userId]);
    const memo = memoResult.rows[0];
    if (!memo) throw new MemoNotFoundError(id);
    const existing = presentJson(memo.ai_suggestion) as MemoSuggestion | null;
    const suggestion = existing ?? buildSuggestion(String(memo.memo_text));

    const userResult = await client.query(`SELECT task_usage_count, task_usage_period_start,
      task_usage_period_start = date_trunc('month', CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Tokyo')::date AS period_current
      FROM users WHERE id = $1::bigint FOR UPDATE`, [userId]);
    const user = userResult.rows[0];
    let usageCount = Number(user?.task_usage_count ?? 0);
    if (!user?.period_current) {
      const initial = user?.task_usage_period_start == null
        ? await client.query(`SELECT count(*)::int AS count FROM tasks WHERE user_id = $1::bigint
            AND created_at >= date_trunc('month', CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Tokyo') AT TIME ZONE 'Asia/Tokyo'`, [userId])
        : { rows: [{ count: 0 }] };
      usageCount = Number(initial.rows[0]?.count ?? 0);
      await client.query(`UPDATE users SET task_usage_period_start = date_trunc('month', CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Tokyo')::date,
        task_usage_count = $2, updated_at = CURRENT_TIMESTAMP WHERE id = $1::bigint`, [userId, usageCount]);
    }
    const optionId = memo.project_id == null ? null : (await client.query(`SELECT id::text FROM project_status_options
      WHERE project_id = $1::bigint AND canonical_status = 'waiting_approval' ORDER BY position, id LIMIT 1`, [memo.project_id])).rows[0]?.id ?? null;
    const inserted = await client.query(`INSERT INTO tasks
      (user_id, title, project_id, delegation_type, time_budget_minutes, source_memo_id, source_memo_text,
       objective, checklist, expected_output, status, project_status_option_id, ai_plan, created_at, updated_at)
      VALUES ($1::bigint, $2, $3::bigint, $4, $5, $6::bigint, $7, $8, $9::jsonb, $10, $11, $12::bigint,
       $13::jsonb, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP) RETURNING id::text`, [
      userId, suggestion.suggested_title, memo.project_id, suggestion.suggested_delegation_type,
      suggestion.suggested_time_budget, id, memo.memo_text, suggestion.objective,
      JSON.stringify(suggestion.checklist), suggestion.expected_output, "waiting_approval", optionId,
      JSON.stringify(suggestion.ai_plan),
    ]);
    const taskId = inserted.rows[0].id;
    await client.query(`INSERT INTO task_status_events (task_id, event_type, to_status, created_at, updated_at)
      VALUES ($1::bigint, 'created', 'waiting_approval', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`, [taskId]);
    await client.query("UPDATE users SET task_usage_count = task_usage_count + 1, updated_at = CURRENT_TIMESTAMP WHERE id = $1::bigint", [userId]);
    await client.query(`UPDATE memos SET status = 'accepted', ai_suggestion = $3::jsonb, updated_at = CURRENT_TIMESTAMP
      WHERE id = $1::bigint AND user_id = $2::bigint`, [id, userId, JSON.stringify(suggestion)]);
    const memoPayload = await queryMemoShow(client, userId, id);
    await client.query("COMMIT");
    await emitProductEvent(client, userId, "next_action_set", {
      ...(memo.project_id == null ? {} : { project_id: String(memo.project_id) }),
      task_id: String(taskId),
    });
    await emitProductEvent(client, userId, "memo_connected", {
      memo_id: String(id),
      task_id: String(taskId),
      ...(memo.project_id == null ? {} : { project_id: String(memo.project_id) }),
    });
    return {
      ...memoPayload,
      task: { id: String(taskId), title: suggestion.suggested_title, status: "waiting_approval" },
    };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}
