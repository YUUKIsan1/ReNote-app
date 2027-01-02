import type { PoolClient, QueryResultRow } from "pg";
import { memoReadableSql } from "./memos.ts";

const TOKYO_OFFSET_MS = 9 * 60 * 60 * 1_000;
const MAX_VISITED = 20;
const MAX_ITEMS = 3;
const VISITED_KINDS = new Set(["document", "task", "memo"]);

export type VisitedKind = "document" | "task" | "memo";
export interface VisitedRef {
  projectId: string;
  kind: VisitedKind;
  entityId: string;
}
export interface InvalidVisitedEntry {
  project_id: string;
  kind: VisitedKind;
  entity_id: string;
}

const PG_BIGINT_MAX = 9223372036854775807n;

function isCanonicalBigintId(value: string): boolean {
  const parsed = BigInt(value);
  return String(parsed) === value && parsed >= 1n && parsed <= PG_BIGINT_MAX;
}

export function parseVisitedParam(values: string[]): { visited: VisitedRef[]; invalid: InvalidVisitedEntry[] } {
  const seen = new Set<string>();
  const visited: VisitedRef[] = [];
  const invalid: InvalidVisitedEntry[] = [];
  for (const raw of values) {
    const match = /^(\d+):(document|task|memo):(\d+)$/.exec(raw);
    if (!match) continue;
    const entry: InvalidVisitedEntry = { project_id: match[1], kind: match[2] as VisitedKind, entity_id: match[3] };
    if (!isCanonicalBigintId(match[1]) || !isCanonicalBigintId(match[3])) {
      invalid.push(entry);
      continue;
    }
    if (seen.has(match[1])) continue;
    seen.add(match[1]);
    visited.push({ projectId: match[1], kind: entry.kind, entityId: match[3] });
    if (visited.length >= MAX_VISITED) break;
  }
  return { visited, invalid };
}

function iso(value: unknown): string | null {
  if (value == null) return null;
  return (value instanceof Date ? value : new Date(String(value))).toISOString().replace(/\.\d{3}Z$/, "Z");
}

function toMillis(value: unknown): number {
  if (value == null) return Number.NEGATIVE_INFINITY;
  return (value instanceof Date ? value : new Date(String(value))).getTime();
}

function jstTodayStart(now: Date): Date {
  const date = new Date(now.getTime() + TOKYO_OFFSET_MS).toISOString().slice(0, 10);
  return new Date(`${date}T00:00:00+09:00`);
}

async function validateVisited(client: PoolClient, userId: string, visited: VisitedRef[]) {
  const byKind: Record<VisitedKind, string[]> = { document: [], task: [], memo: [] };
  for (const ref of visited) byKind[ref.kind].push(ref.entityId);
  const rows = new Map<string, QueryResultRow>();
  if (byKind.document.length) {
    const result = await client.query(
      `SELECT d.id, d.project_id, d.title, d.updated_at
       FROM documents d WHERE d.id = ANY($1::bigint[]) AND d.user_id = $2::bigint`,
      [byKind.document, userId],
    );
    for (const row of result.rows) rows.set(`document:${row.id}`, row);
  }
  if (byKind.task.length) {
    const result = await client.query(
      `SELECT t.id, t.project_id, t.title, t.updated_at
       FROM tasks t WHERE t.id = ANY($1::bigint[]) AND (
         t.user_id = $2::bigint OR EXISTS (
           SELECT 1 FROM projects vis LEFT JOIN project_memberships pm ON pm.project_id = vis.id
           WHERE vis.id = t.project_id AND (vis.user_id = $2::bigint OR pm.user_id = $2::bigint)))`,
      [byKind.task, userId],
    );
    for (const row of result.rows) rows.set(`task:${row.id}`, row);
  }
  if (byKind.memo.length) {
    const result = await client.query(
      `SELECT m.id, m.project_id, coalesce(m.protection_label,m.memo_text) AS title, m.updated_at
       FROM memos m WHERE m.id = ANY($1::bigint[]) AND ${memoReadableSql("m", "$2")}`,
      [byKind.memo, userId],
    );
    for (const row of result.rows) rows.set(`memo:${row.id}`, row);
  }
  return rows;
}

export async function queryHomeResume(
  client: PoolClient,
  userId: string,
  options: { visited?: VisitedRef[]; invalidVisited?: InvalidVisitedEntry[]; now?: Date } = {},
) {
  const now = options.now ?? new Date();
  const visited = options.visited ?? [];
  const projectResult = await client.query(
    `SELECT p.id, p.name, p.last_activity_at
     FROM projects p
     WHERE p.user_id = $1::bigint
       OR EXISTS (SELECT 1 FROM project_memberships pm WHERE pm.project_id = p.id AND pm.user_id = $1::bigint)`,
    [userId],
  );
  const projects = new Map<string, QueryResultRow>();
  for (const row of projectResult.rows) projects.set(String(row.id), row);

  const visitedRows = visited.length ? await validateVisited(client, userId, visited) : new Map<string, QueryResultRow>();
  const invalidVisited: InvalidVisitedEntry[] = [...(options.invalidVisited ?? [])];
  const verified = new Map<string, QueryResultRow>();
  for (const ref of visited) {
    const row = visitedRows.get(`${ref.kind}:${ref.entityId}`);
    if (!projects.has(ref.projectId) || !row || String(row.project_id) !== ref.projectId) {
      invalidVisited.push({ project_id: ref.projectId, kind: ref.kind, entity_id: ref.entityId });
      continue;
    }
    verified.set(ref.projectId, { ...row, kind: ref.kind });
  }

  const projectIds = [...projects.keys()];
  if (!projectIds.length) return { items: [], invalid_visited: invalidVisited };
  const todayStart = jstTodayStart(now).toISOString();

  const [overdue, inProgress, remaining, suggested, taskEvents, docActivity, memoActivity] = await Promise.all([
    client.query(
      `SELECT DISTINCT ON (t.project_id) t.project_id, t.id, t.title, t.scheduled_at, t.updated_at
       FROM tasks t
       WHERE t.project_id = ANY($1::bigint[])
         AND t.status IN ('pending', 'in_progress')
         AND t.scheduled_at < $2::timestamptz
       ORDER BY t.project_id, t.scheduled_at ASC, t.id ASC`,
      [projectIds, todayStart],
    ),
    client.query(
      `SELECT DISTINCT ON (t.project_id) t.project_id, t.id, t.title, t.updated_at
       FROM tasks t
       WHERE t.project_id = ANY($1::bigint[]) AND t.status = 'in_progress'
       ORDER BY t.project_id, t.updated_at DESC, t.id ASC`,
      [projectIds],
    ),
    client.query(
      `SELECT t.project_id, COUNT(*)::int AS count
       FROM tasks t
       WHERE t.project_id = ANY($1::bigint[])
         AND t.status IN ('pending', 'in_progress', 'waiting_approval', 'revising', 'failed')
       GROUP BY t.project_id`,
      [projectIds],
    ),
    client.query(
      `SELECT m.project_id, COUNT(*)::int AS count,
         (array_agg(m.id ORDER BY m.created_at ASC, m.id ASC))[1] AS oldest_id
       FROM memos m
       WHERE m.project_id = ANY($1::bigint[]) AND m.status = 'suggested' AND m.user_id = $2::bigint
       GROUP BY m.project_id`,
      [projectIds, userId],
    ),
    client.query(
      `SELECT t.project_id, MAX(e.created_at) AS latest_at
       FROM task_status_events e JOIN tasks t ON t.id = e.task_id
       WHERE t.project_id = ANY($1::bigint[])
       GROUP BY t.project_id`,
      [projectIds],
    ),
    client.query(
      `SELECT d.project_id, MAX(d.updated_at) AS latest_at
       FROM documents d
       WHERE d.project_id = ANY($1::bigint[]) AND d.user_id = $2::bigint
       GROUP BY d.project_id`,
      [projectIds, userId],
    ),
    client.query(
      `SELECT m.project_id, MAX(m.created_at) AS latest_at
       FROM memos m
       WHERE m.project_id = ANY($1::bigint[]) AND m.user_id = $2::bigint
       GROUP BY m.project_id`,
      [projectIds, userId],
    ),
  ]);

  const byProject = (rows: QueryResultRow[]) => {
    const map = new Map<string, QueryResultRow>();
    for (const row of rows) map.set(String(row.project_id), row);
    return map;
  };
  const overdueMap = byProject(overdue.rows);
  const inProgressMap = byProject(inProgress.rows);
  const remainingMap = byProject(remaining.rows);
  const suggestedMap = byProject(suggested.rows);
  const taskEventMap = byProject(taskEvents.rows);
  const docActivityMap = byProject(docActivity.rows);
  const memoActivityMap = byProject(memoActivity.rows);

  const items = [];
  for (const [projectId, project] of projects) {
    let resume: Record<string, unknown> | null = null;
    const signals: number[] = [];
    if (overdueMap.has(projectId)) {
      const task = overdueMap.get(projectId)!;
      resume = { kind: "scheduled_task", task_id: String(task.id), title: task.title };
    } else if (inProgressMap.has(projectId)) {
      const task = inProgressMap.get(projectId)!;
      resume = { kind: "in_progress_task", task_id: String(task.id), title: task.title };
    } else if (verified.has(projectId)) {
      const row = verified.get(projectId)!;
      const key = `${row.kind}_id`;
      resume = { kind: "last_opened", [key]: String(row.id), title: row.title };
    } else if (suggestedMap.has(projectId)) {
      const memo = suggestedMap.get(projectId)!;
      resume = { kind: "suggested_memos", memo_id: String(memo.oldest_id), count: Number(memo.count) };
    } else if (Number(remainingMap.get(projectId)?.count ?? 0) > 0) {
      resume = { kind: "remaining", count: Number(remainingMap.get(projectId)!.count) };
    }
    if (!resume) continue;
    signals.push(
      toMillis(project.last_activity_at),
      toMillis(taskEventMap.get(projectId)?.latest_at),
      toMillis(docActivityMap.get(projectId)?.latest_at),
      toMillis(memoActivityMap.get(projectId)?.latest_at),
      toMillis(verified.get(projectId)?.updated_at),
    );
    const freshest = Math.max(...signals);
    items.push({
      project_id: projectId,
      project_name: project.name,
      resume,
      last_activity_at: Number.isFinite(freshest) ? iso(new Date(freshest)) : null,
      sort_key: freshest,
    });
  }

  items.sort((a, b) => b.sort_key - a.sort_key || Number(a.project_id) - Number(b.project_id));
  return {
    items: items.slice(0, MAX_ITEMS).map(({ sort_key: _sortKey, ...item }) => item),
    invalid_visited: invalidVisited,
  };
}
