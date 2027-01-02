import { botVisibility } from "./bot-visibility.ts";
import { z } from "zod";
import type { PoolClient } from "pg";
import type { BotSession } from "./types.ts";
import { AuthenticationError } from "./auth.ts";
const id = z
  .string()
  .regex(/^[1-9][0-9]{0,18}$/)
  .refine(
    (v) => /^[1-9][0-9]{0,18}$/.test(v) && BigInt(v) <= 9223372036854775807n,
  );
export const taskReadSchema = z.strictObject({
  project_id: id.optional(),
  status: z
    .enum([
      "pending",
      "in_progress",
      "waiting_approval",
      "approved",
      "revising",
      "failed",
    ])
    .optional(),
  limit: z.number().int().min(1).max(50).default(20),
  cursor: z.string().max(2048).optional(),
});
export const resumeReadSchema = z.strictObject({});
export type TaskReadInput = z.infer<typeof taskReadSchema>;
type Client = Pick<PoolClient, "query">;
const STAMP = "'YYYY-MM-DD\"T\"HH24:MI:SS.US'";

function requireScope(
  session: BotSession,
  scope: "tasks:read" | "resume:read",
): void {
  if (session.kind !== "bot" || !session.scopes.includes(scope))
    throw new AuthenticationError("Unauthorized");
}

export async function queryBotTasks(
  client: Client,
  session: BotSession,
  input: TaskReadInput,
  afterId: string | null = null,
) {
  requireScope(session, "tasks:read");
  const visible = await botVisibility(client);
  const result = await client.query(
    `SELECT t.id::text, left(t.title, 200) AS title, length(t.title) > 200 AS title_truncated,
       t.status, t.project_id::text, to_char(t.scheduled_at, ${STAMP}) || 'Z' AS scheduled_at,
       t.xmin::text || ':' || to_char(t.updated_at, ${STAMP}) || 'Z' AS version
     FROM tasks t
     WHERE t.user_id = $1::bigint AND (t.project_id IS NULL OR EXISTS (
       SELECT 1 FROM projects p WHERE p.id = t.project_id AND p.user_id = $1::bigint))
       AND ${visible.task("t")} AND ($2::bigint IS NULL OR t.project_id = $2::bigint)
       AND ($3::text IS NULL OR t.status = $3::text)
       AND ($4::bigint IS NULL OR t.id < $4::bigint)
     ORDER BY t.id DESC LIMIT $5::int`,
    [
      session.userId,
      input.project_id ?? null,
      input.status ?? null,
      afterId,
      input.limit + 1,
    ],
  );
  const rows = result.rows.slice(0, input.limit);
  return {
    items: rows.map((row) => ({
      id: row.id,
      title: row.title,
      status: row.status,
      project_id: row.project_id,
      scheduled_at: row.scheduled_at,
      version: row.version,
    })),
    has_more: result.rows.length > input.limit,
    last_id: rows.at(-1)?.id ?? null,
    truncated: rows.some((row) => row.title_truncated === true),
  };
}

export async function queryBotResumeCards(client: Client, session: BotSession) {
  requireScope(session, "resume:read");
  // Dedicated owner-only inputs: Home deliberately includes memberships and must stay unchanged.
  const visible = await botVisibility(client);
  const result = await client.query(
    `WITH owned_projects AS MATERIALIZED (
       SELECT id, left(name,200) AS name, length(name) > 200 AS name_truncated FROM projects WHERE user_id = $1::bigint
     ), owned_tasks AS MATERIALIZED (
       SELECT t.id,t.project_id,left(t.title,200) AS title,length(t.title)>200 AS title_truncated,
         t.status,t.scheduled_at,t.updated_at
       FROM tasks t JOIN owned_projects p ON p.id=t.project_id WHERE t.user_id=$1::bigint AND ${visible.task("t")}
     ), task_stats AS (
       SELECT project_id, count(*) FILTER (WHERE status IN ('pending','in_progress','waiting_approval','revising','failed'))::int AS remaining,
         max(updated_at) AS latest_at FROM owned_tasks GROUP BY project_id
     ), memo_stats AS (
       SELECT m.project_id,count(*) FILTER (WHERE m.status='suggested')::int AS suggested,max(m.created_at) AS latest_at
       FROM memos m JOIN owned_projects p ON p.id=m.project_id WHERE m.user_id=$1::bigint AND NOT m.protection_enabled GROUP BY m.project_id
     ), doc_stats AS (
       SELECT d.project_id,max(d.updated_at) AS latest_at
       FROM documents d JOIN owned_projects p ON p.id=d.project_id WHERE d.user_id=$1::bigint AND ${visible.document("d")} GROUP BY d.project_id
     )
     SELECT p.id::text AS project_id,p.name AS project_name,p.name_truncated,
       coalesce(overdue.id,active.id)::text AS task_id,coalesce(overdue.title,active.title) AS task_title,
       coalesce(overdue.title_truncated,active.title_truncated,false) AS task_title_truncated,
       CASE WHEN overdue.id IS NOT NULL THEN 'scheduled_task' WHEN active.id IS NOT NULL THEN 'in_progress_task'
         WHEN coalesce(m.suggested,0)>0 THEN 'suggested_memos' ELSE 'remaining' END AS kind,
       CASE WHEN coalesce(m.suggested,0)>0 THEN m.suggested ELSE t.remaining END AS count,
       to_char(greatest(t.latest_at,m.latest_at,d.latest_at),${STAMP}) || 'Z' AS last_activity_at
     FROM owned_projects p
     LEFT JOIN task_stats t ON t.project_id=p.id
     LEFT JOIN memo_stats m ON m.project_id=p.id
     LEFT JOIN doc_stats d ON d.project_id=p.id
     LEFT JOIN LATERAL (SELECT id,title,title_truncated FROM owned_tasks
       WHERE project_id=p.id AND status IN ('pending','in_progress')
         AND scheduled_at < ((CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Tokyo')::date::timestamp AT TIME ZONE 'Asia/Tokyo') AT TIME ZONE 'UTC'
       ORDER BY scheduled_at ASC,id ASC LIMIT 1) overdue ON true
     LEFT JOIN LATERAL (SELECT id,title,title_truncated FROM owned_tasks WHERE project_id=p.id AND status='in_progress'
       ORDER BY updated_at DESC,id ASC LIMIT 1) active ON true
     WHERE overdue.id IS NOT NULL OR active.id IS NOT NULL OR coalesce(m.suggested,0)>0 OR coalesce(t.remaining,0)>0
     ORDER BY last_activity_at DESC NULLS LAST,p.id DESC LIMIT 3`,
    [session.userId],
  );
  return {
    items: result.rows.map((row) => ({
      project_id: row.project_id,
      project_name: row.project_name,
      resume: row.task_id
        ? { kind: row.kind, task_id: row.task_id, title: row.task_title }
        : { kind: row.kind, count: row.count },
      last_activity_at: row.last_activity_at,
      source: row.task_id
        ? { kind: "task", id: row.task_id, href: `/tasks/${row.task_id}` }
        : {
            kind: "project",
            id: row.project_id,
            href: `/projects/${row.project_id}`,
          },
    })),
    truncated: result.rows.some(
      (row) => row.name_truncated || row.task_title_truncated,
    ),
  };
}
