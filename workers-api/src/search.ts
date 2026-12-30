import type { PoolClient } from "pg";
import { sanitizeSqlLike } from "./documents.ts";
import { memoListReadableSql, memoReadableSql } from "./memos.ts";

const types = ["document", "memo", "task", "event", "journal", "project"] as const;
type Kind = typeof types[number];
export type SearchParams = { q: string; types: Kind[]; limit: number; knowledgeOnly: boolean };

export function parseSearch(params: URLSearchParams): SearchParams | null {
  const q = params.get("q")?.trim();
  const requested = params.get("types")?.split(",") ?? types;
  const limit = params.get("limit") ?? "5";
  const kind = params.get("document_kind");
  if (!q || q.includes("\0") || [...q].length > 100 || !/^(?:[1-9]|1\d|20)$/.test(limit)
    || !requested.every((value): value is Kind => types.some(type => type === value))
    || (kind !== null && kind !== "knowledge")) return null;
  return { q, types: [...new Set(requested)], limit: Number(limit), knowledgeOnly: kind === "knowledge" };
}

// Both search surfaces use literal ILIKE and mask protected bodies before matching.
export const searchPattern = (term: string) => `%${sanitizeSqlLike(term)}%`;
export const documentSearchBody = (alias: "" | "d." = "") =>
  `CASE WHEN NOT ${alias}protection_enabled THEN ${alias}excerpt END`;
export const memoSearchBody = "CASE WHEN NOT m.protection_enabled THEN m.memo_text END";

const projectAccess = `(p.user_id = $1 OR EXISTS (
  SELECT 1 FROM project_memberships pm WHERE pm.project_id = p.id AND pm.user_id = $1
))`;

// Only the columns projected here can supply a match or snippet. Keep the list
// permission for memos distinct from the detail permission for a task's source.
const sources = {
  document: {
    fields: ["title", "body"],
    sql: `SELECT id, updated_at, title, protection_enabled AS protected,
        ${documentSearchBody()} AS body
      FROM documents WHERE user_id = $1 AND closed_at IS NULL`,
  },
  memo: {
    fields: ["title", "body", "project_name"],
    sql: `SELECT m.id, m.updated_at, m.protection_enabled AS protected,
        CASE WHEN m.protection_enabled THEN m.protection_label END AS title,
        ${memoSearchBody} AS body,
        CASE WHEN NOT m.protection_enabled THEN p.name END AS project_name,
        CASE WHEN NOT m.protection_enabled THEN left(m.memo_text, 36) END AS preview
      FROM memos m LEFT JOIN projects p ON p.id = m.project_id WHERE ${memoListReadableSql}`,
  },
  task: {
    fields: ["title", "description", "objective", "source_memo", "source_text", "project_name"],
    sql: `SELECT t.id, t.updated_at, t.title, t.description, t.objective, p.name AS project_name,
        CASE WHEN NOT m.protection_enabled THEN m.memo_text END AS source_memo,
        CASE WHEN t.source_memo_id IS NULL OR NOT m.protection_enabled THEN t.source_memo_text END AS source_text
      FROM tasks t LEFT JOIN projects p ON p.id = t.project_id
      LEFT JOIN memos m ON m.id = t.source_memo_id AND ${memoReadableSql("m", "$1")}
      WHERE t.user_id = $1 OR ${projectAccess}`,
  },
  event: {
    fields: ["title", "description"],
    sql: `SELECT id, updated_at, title, description,
        (start_at AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Tokyo')::date::text AS date
      FROM calendar_events WHERE user_id = $1`,
  },
  journal: {
    fields: ["title", "body"],
    sql: `SELECT id, updated_at, title, body, entry_date::text AS date
      FROM journal_entries WHERE user_id = $1`,
  },
  project: {
    fields: ["title", "description", "outcome"],
    sql: `SELECT p.id, p.updated_at, p.name AS title, p.description, p.outcome
      FROM projects p WHERE ${projectAccess}`,
  },
};

function searchSql(type: Kind, knowledgeOnly: boolean) {
  const { sql, fields } = sources[type];
  const knowledge = type === "document" && knowledgeOnly ? " AND document_kind = 'knowledge'" : "";
  const protectedField = type === "document" || type === "memo" ? "protected" : "false";
  const date = type === "event" || type === "journal" ? ", date" : "";
  const title = type === "memo" ? "coalesce(title, preview)" : "title";
  // All identifiers are static. Restrict the payload to a small window even for long documents.
  return `SELECT id::text, updated_at, ${title} AS title, ${protectedField} AS protected${date},
      matched_in, CASE WHEN ${protectedField} THEN '' ELSE
        substr(hit, greatest(1, pos - 40), least(40, pos - 1) + length($4) + 40) END AS snippet
    FROM (${sql}${knowledge}) visible
    CROSS JOIN LATERAL (
      SELECT field AS matched_in, hit, strpos(lower(hit), lower($4)) AS pos
      FROM (VALUES ${fields.map((field, i) => `(${i}, '${field}', visible.${field})`).join(", ")}) AS candidates(priority, field, hit)
      WHERE hit ILIKE $2 ORDER BY priority LIMIT 1
    ) best
    ORDER BY (matched_in = 'title') DESC, updated_at DESC, visible.id DESC LIMIT $3`;
}

export async function querySearch(client: PoolClient, userId: string, params: SearchParams) {
  const results = [];
  const failed_types: Kind[] = [];
  const values = [userId, searchPattern(params.q), params.limit, params.q];
  // A single reader connection runs independent statements, without a shared transaction.
  for (const type of params.types) {
    try {
      const { rows } = await client.query(searchSql(type, params.knowledgeOnly), values);
      for (const row of rows) {
        results.push({ type, ...row, snippet: row.snippet.replace(/<[^<>]*>/g, "") });
      }
    } catch (error) {
      failed_types.push(type);
      if (failed_types.length === params.types.length) throw error;
    }
  }
  return { results, failed_types };
}
