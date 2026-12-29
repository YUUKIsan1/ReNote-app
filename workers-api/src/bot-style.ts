import { botVisibility } from "./bot-visibility.ts";
import { z } from "zod";
import type { PoolClient } from "pg";
import { AuthenticationError } from "./auth.ts";
import { browser } from "./bot-requests.ts";
import { parseSheetData, SheetInputError, type SheetRow } from "../../shared/document-sheet.ts";
import type { AuthenticatedSession, BotSession } from "./types.ts";

type Client = Pick<PoolClient, "query">;
const reference = z.string().regex(/^[1-9][0-9]{0,18}$/).refine(v => BigInt(v) <= 9223372036854775807n).nullable();
export const styleSettingsSchema = z.strictObject({ style_document_id: reference.optional(), metrics_sheet_id: reference.optional() })
  .refine(v => Object.keys(v).length > 0);
export class BotStyleUnavailableError extends Error { constructor() { super("bot_style_unavailable"); } }
export class BotStyleTargetError extends Error { readonly code = "style_target_unavailable"; constructor() { super("style_target_unavailable"); } }
const encoder = new TextEncoder();
const LIMIT = 16 * 1024;
const OWNED = `d.user_id=$1::bigint AND (d.project_id IS NULL OR EXISTS(SELECT 1 FROM projects p WHERE p.id=d.project_id AND p.user_id=d.user_id))`;
export async function styleStorageReady(client: Client) {
  const result = await client.query(`SELECT to_regclass('public.bot_style_settings') IS NOT NULL
    AND to_regprocedure('public.read_bot_style_feedback()') IS NOT NULL
    AND to_regprocedure('public.read_bot_style_metrics()') IS NOT NULL AS ready`);
  return result.rows[0]?.ready === true;
}
export function trimStyleText(body: string, originalBytes = encoder.encode(body).length) {
  let bytes = 0, prefix = "";
  for (const ch of body) { const size = encoder.encode(ch).length; if (bytes + size > LIMIT) break; prefix += ch; bytes += size; }
  return { body: prefix, body_bytes: originalBytes, truncated: originalBytes > bytes };
}
/** Sheets have no per-row creation timestamp. The saved array's tail is the newest; no date-column inference. */
export function styleMetrics(raw: unknown) {
  const data = parseSheetData(raw);
  const columns = data.columns.map(c => ({ id: c.id, name: c.name, type: c.type }));
  const selected = data.rows.slice(-20).reverse();
  const original_bytes = encoder.encode(JSON.stringify({ columns, rows: selected })).length;
  const rows: SheetRow[] = [];
  for (const row of selected) {
    if (encoder.encode(JSON.stringify({ columns, rows: [...rows, row] })).length > LIMIT) break;
    rows.push(row);
  }
  return { columns, rows, total_rows: data.rows.length, original_bytes, truncated: rows.length !== selected.length };
}
async function settings(client: Client, userId: string) {
  const visible = await botVisibility(client);
  const result = await client.query(`SELECT d.id::text AS style_id,left(d.title,200) AS style_title,
      m.id::text AS metrics_id,left(m.title,200) AS metrics_title
    FROM bot_style_settings s
    LEFT JOIN documents d ON d.id=s.style_document_id AND d.user_id=s.user_id AND d.content_format='page' AND ${visible.document('d')}
      AND (d.project_id IS NULL OR EXISTS(SELECT 1 FROM projects p WHERE p.id=d.project_id AND p.user_id=s.user_id))
    LEFT JOIN documents m ON m.id=s.metrics_sheet_id AND m.user_id=s.user_id AND m.content_format='sheet' AND ${visible.document('m')}
      AND (m.project_id IS NULL OR EXISTS(SELECT 1 FROM projects p WHERE p.id=m.project_id AND p.user_id=s.user_id))
    WHERE s.user_id=$1::bigint`, [userId]);
  const row = result.rows[0];
  return { style_document: row?.style_id ? { id: row.style_id as string, title: row.style_title as string } : null,
    metrics_sheet: row?.metrics_id ? { id: row.metrics_id as string, title: row.metrics_title as string } : null };
}
export function readBrowserStyleSettings(client: Client, session: AuthenticatedSession) {
  return browser(client, session, false, async userId => {
    if (!await styleStorageReady(client)) throw new BotStyleUnavailableError();
    return settings(client, userId);
  });
}
export function saveBrowserStyleSettings(client: Client, session: AuthenticatedSession, raw: unknown) {
  const input = styleSettingsSchema.parse(raw);
  return browser(client, session, true, async userId => {
    if (!await styleStorageReady(client)) throw new BotStyleUnavailableError();
    for (const [field, format] of [["style_document_id", "page"], ["metrics_sheet_id", "sheet"]] as const) {
      if (!input[field]) continue;
      const visible = await botVisibility(client);
      const doc = await client.query(`SELECT id FROM documents d WHERE d.id=$2::bigint AND ${OWNED} AND d.content_format=$3 AND ${visible.document('d')} FOR SHARE`, [userId, input[field], format]);
      if (!doc.rows[0]) throw new BotStyleTargetError();
    }
    // Partial PUT is intentional: the Document menu changes only style, never resets metrics.
    const fields = (["style_document_id", "metrics_sheet_id"] as const).filter(k => Object.hasOwn(input, k));
    await client.query(`INSERT INTO bot_style_settings(user_id,${fields.join(",")}) VALUES($1::bigint,${fields.map((_, i) => `$${i + 2}::bigint`).join(",")})
      ON CONFLICT(user_id) DO UPDATE SET ${fields.map(k => `${k}=EXCLUDED.${k}`).join(",")}`, [userId, ...fields.map(k => input[k])]);
    return settings(client, userId);
  });
}
/** Called inside the verified grant transaction. No target or owner arguments are accepted from MCP input. */
export async function queryBotStyleNote(client: Client, session: BotSession) {
  if (session.kind !== "bot" || !session.scopes.includes("documents:read")) throw new AuthenticationError("Unauthorized");
  const empty = { style_note: null, metrics: null, recent_feedback: [] };
  if (!await styleStorageReady(client)) return empty;
  const result = await client.query(`SELECT s.style_document_id::text,s.metrics_sheet_id::text FROM bot_style_settings s WHERE s.user_id=$1::bigint`, [session.userId]);
  const refs = result.rows[0];
  let style_note: ({ id: string; title: string; version: string } & ReturnType<typeof trimStyleText>) | null = null;
  if (refs?.style_document_id) {
    const visible = await botVisibility(client);
    const found = await client.query(`SELECT d.id::text,left(d.title,200) AS title,left(coalesce(d.excerpt,''),16384) AS body,
      octet_length(coalesce(d.excerpt,'')) AS body_bytes,
      d.xmin::text||':'||to_char(d.updated_at,'YYYY-MM-DD"T"HH24:MI:SS.US')||'Z' AS version
      FROM documents d WHERE ${OWNED} AND d.id=$2::bigint AND d.content_format='page' AND ${visible.document('d')}`, [session.userId, refs.style_document_id]);
    const row = found.rows[0];
    if (row) style_note = { id: row.id, title: row.title, version: row.version, ...trimStyleText(row.body, Number(row.body_bytes)) };
  }
  let metrics: ({ id: string; title: string } & ReturnType<typeof styleMetrics>) | null = null;
  if (refs?.metrics_sheet_id) {
    const found = await client.query("SELECT id,title,data FROM public.read_bot_style_metrics()");
    const row = found.rows[0];
    if (row) {
      try { metrics = { id: row.id, title: row.title, ...styleMetrics(row.data) }; }
      catch (error) { if (!(error instanceof SheetInputError)) throw error; }
      // Invalid stored sheet content must not discard valid style/feedback or enter logs.
    }
  }
  const feedback = await client.query("SELECT decision,note,created_at,result_title FROM public.read_bot_style_feedback()");
  const recent_feedback = feedback.rows.slice(0, 20).map(row => ({ decision: row.decision, note: row.note ?? null,
    created_at: new Date(row.created_at).toISOString(), result_title: row.result_title ?? null }));
  return { style_note, metrics, recent_feedback };
}
