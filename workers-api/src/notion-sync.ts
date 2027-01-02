import { recordDocumentRevision } from "./document-revisions.ts";
import type { PoolClient } from "pg";
import type { Env } from "./types.ts";
import { decryptIntegrationToken } from "./integration-token-codec.ts";
import { NotionConnectionValidationError, notionRequest, verifyDatabase } from "./notion-connection-writes.ts";
import { notionPageTitle, renderNotionBlocks, walkNotionBlocks } from "./notion-import.ts";

type Client = Pick<PoolClient, "query">;
type Options = { fetcher?: typeof fetch; now?: Date };
const EXCERPT_MAX_BYTES = 256_000;
const MAX_PAGES_PER_SYNC = 50;

function requiredSecret(env: Env) {
  const value = env.SECRET_KEY_BASE?.trim();
  if (!value) throw new NotionConnectionValidationError("SECRET_KEY_BASE is required");
  return value;
}

function excerpt(markdown: string): string {
  const bytes = new TextEncoder().encode(markdown);
  return bytes.length <= EXCERPT_MAX_BYTES ? markdown : new TextDecoder().decode(bytes.slice(0, EXCERPT_MAX_BYTES));
}

function editedAt(value: unknown, now: Date): Date {
  const parsed = typeof value === "string" ? new Date(value) : new Date(Number.NaN);
  return Number.isNaN(parsed.getTime()) ? now : parsed;
}

async function upsertDocument(client: Client, userId: string, page: Record<string, unknown>, markdown: string, now: Date) {
  const pageId = String(page.id ?? "");
  const generatedAt = editedAt(page.last_edited_time, now);
  await client.query("BEGIN");
  try {
    const outcome = await savePage(client, userId, pageId, notionPageTitle(page), excerpt(markdown), generatedAt, now);
    await client.query("COMMIT");
    return outcome;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

async function savePage(client: Client, userId: string, pageId: string, title: string, body: string, generatedAt: Date, now: Date) {
  const existing = await client.query(`SELECT id::text, updated_at, protection_enabled, content_format, title, excerpt FROM documents
    WHERE user_id = $1::bigint AND external_source = 'notion' AND external_id = $2 LIMIT 1 FOR UPDATE`, [userId, pageId]);
  const row = existing.rows[0];
  if (row && (row.protection_enabled || row.content_format === "sheet" || generatedAt <= new Date(row.updated_at))) return "skipped" as const;
  const values = [title, body, generatedAt];
  if (row) {
    if (title !== row.title || body !== row.excerpt) await recordDocumentRevision(client, userId, row.id, "sync");
    const updated = await client.query(`UPDATE documents SET title = $1, excerpt = $2, generated_at = $3, updated_at = $4
      WHERE id = $5::bigint AND user_id = $6::bigint AND NOT protection_enabled`,
    [...values, now, row.id, userId]);
    if (updated.rowCount === 0) throw new Error("Document unavailable during sync");
    return "updated" as const;
  }
  await client.query(`INSERT INTO documents (
    user_id, title, document_type, document_kind, post_format, excerpt, tags, publication_status,
    generated_at, external_source, external_id, created_at, updated_at
  ) VALUES ($1::bigint, $2, 'draft', 'knowledge', 'article', $3, '{}', 'draft', $4, 'notion', $5, $6, $6)
  RETURNING id::text`, [userId, values[0], values[1], generatedAt, pageId, now]);
  return "created" as const;
}

export async function syncNotion(client: Client, userId: string, env: Env, options: Options = {}) {
  const now = options.now ?? new Date();
  const fetcher = options.fetcher ?? fetch;
  try {
    const connection = await client.query(`SELECT access_token_ciphertext, database_id, sync_enabled
      FROM notion_connections WHERE user_id = $1::bigint LIMIT 1`, [userId]);
    const row = connection.rows[0];
    if (!row?.access_token_ciphertext) throw new NotionConnectionValidationError("Notion が未接続です");
    if (!row.database_id) throw new NotionConnectionValidationError("Database ID を設定してください");
    if (row.sync_enabled !== true) throw new NotionConnectionValidationError("sync_enabled が OFF です");
    const token = await decryptIntegrationToken(row.access_token_ciphertext, requiredSecret(env));
    const databaseId = await verifyDatabase(token, row.database_id, fetcher);
    if (databaseId !== row.database_id) {
      await client.query("UPDATE notion_connections SET database_id = $1, updated_at = NOW() WHERE user_id = $2::bigint", [databaseId, userId]);
    }
    const counts = { synced_count: 0, created_count: 0, updated_count: 0, skipped_count: 0, truncated_count: 0 };
    let fetched = 0;
    let cursor: string | undefined;
    do {
      const body = cursor ? { start_cursor: cursor } : {};
      const response = await notionRequest(token, `/v1/databases/${encodeURIComponent(databaseId)}/query`, fetcher, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
      });
      const pages = Array.isArray(response.results) ? response.results : [];
      for (const value of pages) {
        if (fetched >= MAX_PAGES_PER_SYNC) break;
        fetched += 1;
        if (!value || typeof value !== "object") continue;
        const page = value as Record<string, unknown>;
        const pageId = typeof page.id === "string" ? page.id : "";
        if (!pageId) { counts.skipped_count += 1; continue; }
        const walked = await walkNotionBlocks(pageId, (blockId, next) => notionRequest(
          token,
          `/v1/blocks/${encodeURIComponent(blockId)}/children${next ? `?start_cursor=${encodeURIComponent(next)}` : ""}`,
          fetcher,
        ));
        if (walked.truncated) counts.truncated_count += 1;
        const markdown = renderNotionBlocks(walked.entries);
        if (!markdown) { counts.skipped_count += 1; continue; }
        const outcome = await upsertDocument(client, userId, page, markdown, now);
        if (outcome === "created") { counts.created_count += 1; counts.synced_count += 1; }
        else if (outcome === "updated") { counts.updated_count += 1; counts.synced_count += 1; }
        else counts.skipped_count += 1;
      }
      cursor = response.has_more === true && fetched < MAX_PAGES_PER_SYNC && typeof response.next_cursor === "string" ? response.next_cursor : undefined;
    } while (cursor);
    await client.query(`UPDATE notion_connections SET last_synced_at = $1, last_sync_error = NULL, updated_at = $1
      WHERE user_id = $2::bigint`, [now, userId]);
    return { notion_sync: counts };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Notion sync failed";
    await client.query("UPDATE notion_connections SET last_sync_error = $1, updated_at = NOW() WHERE user_id = $2::bigint", [message, userId]);
    throw error;
  }
}
