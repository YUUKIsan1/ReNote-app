import { ProtectionError } from "./content-protection.ts";
import type { PoolClient } from "pg";
import type { Env } from "./types.ts";
import { decryptIntegrationToken } from "./integration-token-codec.ts";
import { NotionConnectionValidationError, notionRequest, verifyDatabase } from "./notion-connection-writes.ts";
import { DocumentNotFoundError } from "./documents.ts";

type Client = Pick<PoolClient, "query">;
type Options = { fetcher?: typeof fetch; now?: Date };
type Row = Record<string, unknown>;
type Block = Record<string, unknown>;

const RICH_TEXT_CHUNK_SIZE = 2_000;
const BLOCK_LIMIT = 100;

export class NotionPushConflictError extends Error {}

function secret(env: Env) {
  const value = env.SECRET_KEY_BASE?.trim();
  if (!value) throw new NotionConnectionValidationError("SECRET_KEY_BASE is required");
  return value;
}

function date(value: unknown, fallback: Date) {
  const parsed = new Date(String(value ?? ""));
  return Number.isNaN(parsed.getTime()) ? fallback : parsed;
}

function richText(text: string) {
  const chunks = Array.from(text || "").reduce<string[]>((result, character) => {
    const last = result.at(-1) ?? "";
    if (Array.from(last).length >= RICH_TEXT_CHUNK_SIZE) result.push(character);
    else if (result.length) result[result.length - 1] = last + character;
    else result.push(character);
    return result;
  }, []);
  return (chunks.length ? chunks : [""]).map((content) => ({ type: "text", text: { content } }));
}

function lineBlock(line: string): Block {
  const value = line.trim();
  if (value === "---") return { object: "block", type: "divider", divider: {} };
  for (const [prefix, type] of [["### ", "heading_3"], ["## ", "heading_2"], ["# ", "heading_1"]] as const) {
    if (value.startsWith(prefix)) return { object: "block", type, [type]: { rich_text: richText(value.slice(prefix.length)) } };
  }
  if (value.startsWith("- ")) return { object: "block", type: "bulleted_list_item", bulleted_list_item: { rich_text: richText(value.slice(2)) } };
  const numbered = value.match(/^\d+\.\s+(.*)$/);
  if (numbered) return { object: "block", type: "numbered_list_item", numbered_list_item: { rich_text: richText(numbered[1]!) } };
  return { object: "block", type: "paragraph", paragraph: { rich_text: richText(line) } };
}

export function markdownToNotionBlocks(markdown: string): Block[] {
  const blocks: Block[] = [];
  let code: string[] | null = null;
  let language = "plain text";
  for (const line of markdown.split(/\r?\n/)) {
    if (line.startsWith("```")) {
      if (code) { blocks.push({ object: "block", type: "code", code: { rich_text: richText(code.join("\n")), language } }); code = null; }
      else { code = []; language = line.slice(3).trim() || "plain text"; }
    } else if (code) code.push(line);
    else blocks.push(lineBlock(line));
  }
  if (code) blocks.push({ object: "block", type: "code", code: { rich_text: richText(code.join("\n")), language } });
  return blocks.length ? blocks : [lineBlock("")];
}

async function existingBlockIds(token: string, pageId: string, fetcher: typeof fetch) {
  const ids: string[] = [];
  let cursor: string | undefined;
  do {
    const suffix = cursor ? `?start_cursor=${encodeURIComponent(cursor)}` : "";
    const response = await notionRequest(token, `/v1/blocks/${encodeURIComponent(pageId)}/children${suffix}`, fetcher);
    for (const block of Array.isArray(response.results) ? response.results : []) {
      if (block && typeof block === "object" && typeof (block as Row).id === "string") ids.push(String((block as Row).id));
      if (ids.length > BLOCK_LIMIT) throw new NotionConnectionValidationError(`Notion page の top-level block 数が上限 (${BLOCK_LIMIT}) を超えています`);
    }
    cursor = response.has_more === true && typeof response.next_cursor === "string" ? response.next_cursor : undefined;
  } while (cursor);
  return ids;
}

export async function pushNotionDocument(client: Client, userId: string, documentId: string, env: Env, options: Options = {}) {
  const now = options.now ?? new Date();
  const fetcher = options.fetcher ?? fetch;
  const selected = await client.query(`SELECT nc.access_token_ciphertext, nc.database_id, nc.sync_enabled,
    d.id::text AS document_id, d.title, d.excerpt, d.external_source, d.external_id,
    d.generated_at, d.updated_at, d.protection_enabled
    FROM notion_connections nc LEFT JOIN documents d ON d.user_id = nc.user_id AND d.id = $2::bigint
    WHERE nc.user_id = $1::bigint LIMIT 1`, [userId, documentId]);
  const row = selected.rows[0] as Row | undefined;
  if (row?.protection_enabled) throw new ProtectionError(409, "保護中のドキュメントはNotionへ送信できません。");
  if (!row?.access_token_ciphertext) throw new NotionConnectionValidationError("Notion が未接続です");
  if (!row.document_id) throw new DocumentNotFoundError(`Couldn't find Document with 'id'=${documentId}`);
  if (!row.database_id) throw new NotionConnectionValidationError("Database ID を設定してください");
  if (row.sync_enabled !== true) throw new NotionConnectionValidationError("sync_enabled が OFF です");
  if (row.external_source !== "notion") throw new NotionConnectionValidationError("Notion 由来の Document のみ反映できます");
  const pageId = String(row.external_id ?? "");
  if (!pageId) throw new NotionConnectionValidationError("Notion page ID がありません");
  if (!String(row.excerpt ?? "").trim()) throw new NotionConnectionValidationError("本文が空です");

  const token = await decryptIntegrationToken(String(row.access_token_ciphertext), secret(env));
  const databaseId = await verifyDatabase(token, String(row.database_id), fetcher);
  const page = await notionRequest(token, `/v1/pages/${encodeURIComponent(pageId)}`, fetcher);
  const notionEditedAt = date(page.last_edited_time, now);
  const baseline = date(row.generated_at, now);
  const lastSync = baseline;
  if (notionEditedAt > baseline) {
    const message = date(row.updated_at, now) > lastSync
      ? "Notion と ReNote の両方で更新があります。どちらか一方を先に揃えてから反映してください"
      : "Notion 側が取り込み後に更新されています。ReNote で編集してから反映するか、Notion で内容を確認してください";
    throw new NotionPushConflictError(message);
  }

  const database = await notionRequest(token, `/v1/databases/${encodeURIComponent(databaseId)}`, fetcher);
  const properties = database.properties && typeof database.properties === "object" ? database.properties as Record<string, Row> : {};
  const titleProperty = Object.entries(properties).find(([, property]) => property.type === "title")?.[0];
  if (!titleProperty) throw new NotionConnectionValidationError("Database に title プロパティがありません");
  await notionRequest(token, `/v1/pages/${encodeURIComponent(pageId)}`, fetcher, {
    method: "PATCH", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ properties: { [titleProperty]: { title: richText(String(row.title ?? "")) } } }),
  });
  const oldIds = await existingBlockIds(token, pageId, fetcher);
  const markdown = `# ${String(row.title ?? "")}\n\n${String(row.excerpt)}\n\n---\nReNote Document ${String(row.document_id)}`;
  const blocks = markdownToNotionBlocks(markdown);
  for (let index = 0; index < blocks.length; index += BLOCK_LIMIT) {
    await notionRequest(token, `/v1/blocks/${encodeURIComponent(pageId)}/children`, fetcher, {
      method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ children: blocks.slice(index, index + BLOCK_LIMIT) }),
    });
  }
  for (const id of oldIds) await notionRequest(token, `/v1/blocks/${encodeURIComponent(id)}`, fetcher, {
    method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ archived: true }),
  });
  const refreshed = await notionRequest(token, `/v1/pages/${encodeURIComponent(pageId)}`, fetcher);
  const pushedAt = now;
  await client.query(`UPDATE documents SET generated_at = $1, updated_at = $2
    WHERE id = $3::bigint AND user_id = $4::bigint`, [date(refreshed.last_edited_time, now), pushedAt, documentId, userId]);
  if (databaseId !== row.database_id) await client.query("UPDATE notion_connections SET database_id = $1, updated_at = NOW() WHERE user_id = $2::bigint", [databaseId, userId]);
  return { notion_push: {
    document_id: String(row.document_id), notion_page_id: pageId, notion_database_id: databaseId,
    notion_url: typeof refreshed.url === "string" && refreshed.url ? refreshed.url : `https://www.notion.so/${pageId.replaceAll("-", "")}`,
    pushed_at: pushedAt.toISOString().replace(/\.\d{3}Z$/, "Z"),
  } };
}
