import { botVisibility } from "./bot-visibility.ts";
import { z } from "zod";
import type { PoolClient } from "pg";
import type { BotSession } from "./types.ts";
import { AuthenticationError } from "./auth.ts";
import { readDocumentSheetShape } from "./document-sheets.ts";

const id = z.string().regex(/^[1-9][0-9]{0,18}$/).refine(v => /^[1-9][0-9]{0,18}$/.test(v) && BigInt(v) <= 9223372036854775807n);
export const documentListSchema = z.strictObject({
  project_id: id.optional(),
  status: z.enum(["draft", "published"]).default("draft"),
  limit: z.number().int().min(1).max(50).default(20),
  cursor: z.string().min(1).max(2048).optional(),
});
export const documentGetSchema = z.strictObject({ id });
export type DocumentListInput = z.infer<typeof documentListSchema>;
type Client = Pick<PoolClient, "query">;
const STAMP = `'YYYY-MM-DD"T"HH24:MI:SS.US'`;
const OWNED = `d.user_id = $1::bigint AND (d.project_id IS NULL OR EXISTS (
  SELECT 1 FROM projects p WHERE p.id = d.project_id AND p.user_id = $1::bigint))`;
const SUMMARY = `d.id::text, left(d.title,200) AS title, length(d.title)>200 AS title_truncated,
  d.publication_status AS status, d.project_id::text,
  to_char(d.updated_at,${STAMP}) || 'Z' AS updated_at,
  d.xmin::text || ':' || to_char(d.updated_at,${STAMP}) || 'Z' AS version`;
const fields = (row: Record<string, unknown>) => ({
  id: row.id, title: row.title, status: row.status, project_id: row.project_id,
  updated_at: row.updated_at, version: row.version,
});
export class BotDocumentError extends Error {
  readonly code: "target_unavailable" | "document_too_large";
  constructor(code: "target_unavailable" | "document_too_large") { super(code); this.code = code; }
}
function requireRead(session: BotSession) {
  if (session.kind !== "bot" || !session.scopes.includes("documents:read")) throw new AuthenticationError("Unauthorized");
}
export async function queryBotDocuments(client: Client, session: BotSession, input: DocumentListInput, afterId: string | null = null) {
  requireRead(session);
  const visible = await botVisibility(client);
  const result = await client.query(
    `SELECT ${SUMMARY} FROM documents d WHERE ${OWNED} AND ${visible.document("d")}
      AND ($2::bigint IS NULL OR d.project_id=$2::bigint) AND d.publication_status=$3
      AND ($4::bigint IS NULL OR d.id<$4::bigint) ORDER BY d.id DESC LIMIT $5::int`,
    [session.userId, input.project_id ?? null, input.status, afterId, input.limit + 1],
  );
  const rows = result.rows.slice(0, input.limit);
  return { items: rows.map(fields), has_more: result.rows.length > input.limit,
    last_id: rows.at(-1)?.id as string | undefined, truncated: rows.some(row => row.title_truncated === true) };
}
export async function queryBotDocument(client: Client, session: BotSession, input: z.infer<typeof documentGetSchema>, includeSheet = false) {
  requireRead(session);
  const visible = await botVisibility(client);
  const result = await client.query(
    `SELECT ${SUMMARY}, octet_length(coalesce(d.excerpt,'')) AS body_bytes,
      CASE WHEN octet_length(coalesce(d.excerpt,''))<=65536 THEN coalesce(d.excerpt,'') END AS body
     FROM documents d WHERE ${OWNED} AND ${visible.document("d")} AND d.id=$2::bigint`,
    [session.userId, input.id],
  );
  const row = result.rows[0];
  if (!row) throw new BotDocumentError("target_unavailable");
  // Check Document and Project ownership before looking up the optional shape.
  const sheet = includeSheet && session.scopes.includes("documents:append")
    ? await readDocumentSheetShape(client, session.userId, input.id) : null;
  const metadata = { ...fields(row), body_bytes: Number(row.body_bytes) };
  if (Number(row.body_bytes) > 65536) {
    if (sheet) return { ...metadata, sheet, body_omitted: true as const };
    throw new BotDocumentError("document_too_large");
  }
  return { ...metadata, body: row.body, ...(sheet ? { sheet } : {}) };
}
