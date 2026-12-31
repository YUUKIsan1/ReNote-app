import type { PoolClient } from "pg";
import type { LineProject } from "../../shared/task-line.ts";

type Client = Pick<PoolClient, "query">;
export type Source =
  | { action: "summary"; projectId: string | null; kind: "document" | "memo" | "task"; id: string }
  | { action: "suggest"; projectId: string | null };

export async function ownedProjects(c: Client, owner: string): Promise<LineProject[]> {
  return (
    await c.query<LineProject>(
      `SELECT id::text,name FROM projects WHERE user_id=$1
    AND completed_at IS NULL ORDER BY last_activity_at DESC,id LIMIT 500`,
      [owner],
    )
  ).rows;
}

// The caller sets the browser subject inside the transaction. Without it RLS
// would hide the provenance links needed by the Phase 2 visibility functions.
const taskAllowed = `t.user_id=$1 AND t.project_id IS NOT DISTINCT FROM $2::bigint
  AND public.context_task_visible($1,t.id)
  AND (t.source_memo_id IS NULL OR EXISTS (SELECT FROM memos m
    WHERE m.id=t.source_memo_id AND m.user_id=$1 AND NOT m.protection_enabled
      AND m.project_id IS NOT DISTINCT FROM $2::bigint))`;

// In addition to protection, reject a derived page after a source moves to a
// different project. UNION (without ALL) terminates even for cyclic histories.
const pageAllowed = `d.user_id=$1 AND d.project_id IS NOT DISTINCT FROM $2::bigint
  AND NOT d.protection_enabled AND public.context_document_visible($1,d.id)
  AND NOT EXISTS (
    WITH RECURSIVE parents(kind,id) AS (
      SELECT 'document'::text,d.id UNION
      SELECT l.parent_kind,l.parent_id FROM parents a JOIN context_index_links l
        ON l.owner_id=$1 AND l.child_kind=a.kind AND l.child_id=a.id
    )
    SELECT FROM parents a WHERE CASE a.kind
      WHEN 'document' THEN NOT EXISTS (SELECT FROM documents p WHERE p.id=a.id AND p.user_id=$1
        AND p.project_id IS NOT DISTINCT FROM $2::bigint
        AND (p.source_task_id IS NULL OR EXISTS (SELECT FROM tasks t WHERE t.id=p.source_task_id AND ${taskAllowed})))
      WHEN 'task' THEN NOT EXISTS (SELECT FROM tasks t WHERE t.id=a.id AND ${taskAllowed})
      WHEN 'memo' THEN NOT EXISTS (SELECT FROM memos m WHERE m.id=a.id AND m.user_id=$1
        AND NOT m.protection_enabled AND m.project_id IS NOT DISTINCT FROM $2::bigint)
      ELSE true END)`;

async function passages(c: Client, owner: string, target: Extract<Source, { action: "summary" }>) {
  const params = [owner, target.projectId, target.id];
  const page = `SELECT d.id::text,d.xmin::text AS revision,left(d.excerpt,4000) AS body
    FROM documents d WHERE ${pageAllowed}`;
  const memo = `SELECT m.id::text,m.xmin::text AS revision,left(m.memo_text,4000) AS body FROM memos m
    WHERE m.user_id=$1 AND m.project_id IS NOT DISTINCT FROM $2::bigint AND NOT m.protection_enabled`;
  const sql =
    target.kind === "memo"
      ? memo + " AND m.id=$3"
      : target.kind === "document"
        ? page + " AND d.id=$3"
        : `WITH target AS MATERIALIZED (
      SELECT t.id,t.source_memo_id,t.xmin::text AS revision,
        left(concat_ws(E'\\n',nullif(t.objective,''),nullif(t.description,'')),4000) AS body
      FROM tasks t WHERE t.id=$3 AND ${taskAllowed}
    )
    SELECT id::text,revision,body FROM target
    UNION ALL (${page} AND d.source_task_id IN (SELECT id FROM target) ORDER BY d.updated_at DESC,d.id LIMIT 3)
    UNION ALL (${memo} AND m.id IN (SELECT source_memo_id FROM target))`;
  const rows = (await c.query<{ id: string; revision: string; body: string }>(sql, params)).rows;
  if (!rows.length) return null;
  const sentences = rows.flatMap((row) =>
    row.body
      .split(/\n+|(?<=[。！？])/u)
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 6)
      .map((s) => Array.from(s).slice(0, 120).join("")),
  );
  return { kind: "summary" as const, versions: rows.map((row) => [row.id, row.revision]), choices: [...new Set(sentences)] };
}

async function candidates(c: Client, owner: string, projectId: string | null) {
  // Send facts, not the content of focus notes, task descriptions or artifacts.
  const rows = (
    await c.query(
      `WITH candidates AS MATERIALIZED (
    SELECT t.id,t.xmin::text AS revision,t.title,t.updated_at,t.status,
      (t.scheduled_at + interval '9 hours')::date - (now() AT TIME ZONE 'Asia/Tokyo')::date AS days,
      t.updated_at < (now() AT TIME ZONE 'UTC') - interval '7 days' AS stalled
    FROM tasks t WHERE ${taskAllowed} AND t.status IN ('pending','in_progress','revising','failed')
  ), activity AS (
    SELECT c.*,
      (SELECT max(f.updated_at) FROM focus_sessions f WHERE f.user_id=$1 AND f.task_id=c.id
        AND f.updated_at >= (now() AT TIME ZONE 'UTC') - interval '7 days') AS recent,
      (SELECT max(d.updated_at) FROM documents d WHERE d.source_task_id=c.id AND ${pageAllowed}
        AND d.updated_at >= (now() AT TIME ZONE 'UTC') - interval '7 days') AS material
    FROM candidates c
  )
  SELECT id::text,revision,left(title,180) AS title,status,days,stalled,recent,material FROM activity
    ORDER BY CASE WHEN days=0 THEN 0 WHEN days<0 THEN 1 WHEN days<=3 THEN 2 ELSE 3 END,
      (status='in_progress') DESC,stalled DESC,recent DESC NULLS LAST,material DESC NULLS LAST,
      updated_at DESC,id LIMIT 12`,
      [owner, projectId],
    )
  ).rows;
  const choices = rows.map((row) => {
    const reasons = [
      row.days === 0 ? "今日が期限" : row.days < 0 ? "期限を過ぎています" : row.days > 0 && row.days <= 3 && "3日以内が期限",
      row.stalled && "7日以上更新がありません",
      row.recent && "最近の集中記録があります",
      row.material && "関連資料が最近更新されました",
      row.status === "in_progress" && "進行中です",
    ].filter(Boolean);
    return { id: String(row.id), title: String(row.title), reason: reasons.join("・") || "未完了のタスクです" };
  });
  return { kind: "suggest" as const, versions: rows, choices };
}

export async function readSources(c: Client, owner: string, target: Source) {
  if (
    target.projectId !== null &&
    !(await c.query("SELECT FROM projects WHERE id=$2 AND user_id=$1 AND completed_at IS NULL", [owner, target.projectId]))
      .rowCount
  )
    return null;
  return target.action === "summary" ? passages(c, owner, target) : candidates(c, owner, target.projectId);
}
