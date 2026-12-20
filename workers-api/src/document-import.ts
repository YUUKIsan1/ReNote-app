import type { PoolClient } from "pg";
import { DocumentValidationError, OwnedProjectNotFoundError } from "./documents.ts";
import { importQuotaFor, resolveImportEntitlement } from "./import-quota.ts";

/**
 * Obsidian Vault の .md を Document として取り込む（一方向。書き戻し・同期はしない）。
 * クライアントの検証は信用せず、ここで全項目を検証し直す。
 * - 1リクエスト 50件まで。1件の本文は UTF-8 で 1MB まで。
 * - 書き込み先 Project は本人のものだけ（他人・メンバーの Project は 404 と同じ扱い）。
 * - 同じパス（user_id, external_source='obsidian', external_id）は上書きせずスキップ。
 * - 不正な1件は全体を止めずにスキップし、理由を返す。
 */
export const IMPORT_BATCH_MAX = 50;
export const IMPORT_BODY_MAX_BYTES = 1_048_576;
export const IMPORT_PATH_MAX = 512;
export const IMPORT_TITLE_MAX = 200;
export const IMPORT_ALIASES_MAX = 20;
export const IMPORT_ALIAS_MAX = 200;
export const IMPORT_TAGS_MAX = 12;
export const OBSIDIAN_SOURCE = "obsidian";

export type ImportSkipReason = "exists" | "duplicate" | "invalid_path" | "invalid_body" | "too_large" | "quota_exceeded";

export type ImportResult = {
  created: { path: string; id: string }[];
  skipped: { path: string; reason: ImportSkipReason }[];
};

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;

/** Vault 内の相対パスとして安全なら NFC にして返す。だめなら null。 */
export function normalizeImportPath(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const path = raw.normalize("NFC");
  if (!path || path.length > IMPORT_PATH_MAX) return null;
  if (CONTROL.test(path) || path.includes("\\")) return null;
  if (path.startsWith("/") || /^[A-Za-z]:/.test(path)) return null;
  if (!/\.md$/i.test(path)) return null;
  const segments = path.split("/");
  for (const segment of segments) {
    if (!segment || segment === "." || segment === ".." || segment.startsWith(".")) return null;
    if (segment.trim() !== segment) return null;
  }
  return path;
}

export function titleFromPath(path: string) {
  const name = path.slice(path.lastIndexOf("/") + 1).replace(/\.md$/i, "");
  return name.slice(0, IMPORT_TITLE_MAX);
}

function cleanLine(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const text = value.normalize("NFC").trim();
  if (!text || text.length > max || CONTROL.test(text)) return null;
  return text;
}

export function normalizeImportTags(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const tags: string[] = [];
  for (const value of raw) {
    if (typeof value !== "string") continue;
    const tag = value.replace(/^#+/, "").replace(/\//g, "-").normalize("NFC").toLowerCase().trim();
    if (!tag || !/^[\p{L}\p{N}_-]{1,32}$/u.test(tag) || tags.includes(tag)) continue;
    tags.push(tag);
    if (tags.length === IMPORT_TAGS_MAX) break;
  }
  return tags;
}

export function normalizeImportAliases(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const aliases: string[] = [];
  for (const value of raw) {
    const alias = cleanLine(value, IMPORT_ALIAS_MAX);
    if (!alias || aliases.some((a) => a.toLowerCase() === alias.toLowerCase())) continue;
    aliases.push(alias);
    if (aliases.length === IMPORT_ALIASES_MAX) break;
  }
  return aliases;
}

type ValidItem = { path: string; title: string; body: string; tags: string[]; aliases: string[] };

export function validateImportItem(raw: unknown): ValidItem | { path: string; reason: ImportSkipReason } {
  const item = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const rawPath = typeof item.path === "string" ? item.path.slice(0, IMPORT_PATH_MAX) : "";
  const path = normalizeImportPath(item.path);
  if (!path) return { path: rawPath, reason: "invalid_path" };
  if (typeof item.body !== "string" || item.body.includes("\u0000")) return { path, reason: "invalid_body" };
  if (new TextEncoder().encode(item.body).length > IMPORT_BODY_MAX_BYTES) return { path, reason: "too_large" };
  const title = cleanLine(item.title, IMPORT_TITLE_MAX) ?? titleFromPath(path);
  if (!title) return { path, reason: "invalid_path" };
  return {
    path,
    title,
    // 本文は入力どおり保存する（コードや文字列の結合文字を書き換えない）。正規化は照合用の項目だけ。
    body: item.body,
    tags: normalizeImportTags(item.tags),
    aliases: normalizeImportAliases(item.aliases),
  };
}

export function parseImportRequest(raw: unknown): { projectId: string | null; items: unknown[] } {
  const body = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const items = body.documents;
  if (!Array.isArray(items) || items.length === 0 || items.length > IMPORT_BATCH_MAX) {
    throw new DocumentValidationError(`documents must have 1 to ${IMPORT_BATCH_MAX} items`, {
      documents: [`must have 1 to ${IMPORT_BATCH_MAX} items`],
    });
  }
  const projectValue = body.project_id == null ? "" : String(body.project_id).trim();
  return { projectId: projectValue || null, items };
}

/** 取り込んだ本文（UTF-8）の合計。excerpt に本文を保存している。 */
async function importedMarkdownBytes(client: PoolClient, userId: string): Promise<number> {
  const used = await client.query(
    `SELECT COALESCE(SUM(octet_length(excerpt)), 0)::text AS used
       FROM documents WHERE user_id = $1::bigint AND external_source = $2`,
    [userId, OBSIDIAN_SOURCE],
  );
  return Number(used.rows[0]?.used ?? 0);
}

/**
 * 画像の使用量（document-images バケット）。Storage の SQL（workers-api/sql/storage/supabase_document_images.sql）の関数で読む。
 * 関数がない・実行できない環境（Storage のないローカル DB など）では null（画面は「不明」と出し、上限は Storage が強制）。
 */
async function importedImageBytes(client: PoolClient, userId: string): Promise<number | null> {
  const available = await client.query(
    `SELECT to_regprocedure('public.document_images_used_bytes_for(uuid)') IS NOT NULL
        AND has_function_privilege(to_regprocedure('public.document_images_used_bytes_for(uuid)'), 'EXECUTE') AS ok`,
  );
  if (!available.rows[0]?.ok) return null;
  const used = await client.query(
    `SELECT public.document_images_used_bytes_for(u.supabase_id)::text AS used
       FROM users u WHERE u.id = $1::bigint AND u.supabase_id IS NOT NULL LIMIT 1`,
    [userId],
  );
  return used.rows[0] ? Number(used.rows[0].used) : null;
}

/**
 * 画面に残り容量を出すための値（本文・画像の使用量と上限）。
 * Supabase の Data API（REST/RPC）は本番で止めているので、画像の使用量もここで返す（review）。
 */
export async function queryImportQuota(client: PoolClient, userId: string) {
  const quota = importQuotaFor(await resolveImportEntitlement(userId));
  return {
    markdown: { used_bytes: await importedMarkdownBytes(client, userId), limit_bytes: quota.markdownBytes },
    images: { used_bytes: await importedImageBytes(client, userId), limit_bytes: quota.imageBytes },
  };
}

export async function importDocuments(client: PoolClient, userId: string, raw: unknown): Promise<ImportResult> {
  const { projectId, items } = parseImportRequest(raw);
  const quota = importQuotaFor(await resolveImportEntitlement(userId));
  const result: ImportResult = { created: [], skipped: [] };
  await client.query("BEGIN");
  try {
    if (projectId) {
      if (!/^\d+$/.test(projectId) || BigInt(projectId) <= 0n) throw new OwnedProjectNotFoundError(projectId);
      const project = await client.query(
        "SELECT id FROM projects WHERE id = $1::bigint AND user_id = $2::bigint LIMIT 1",
        [projectId, userId],
      );
      if (!project.rows[0]) throw new OwnedProjectNotFoundError(projectId);
    }
    // 上限の確認と追加を同じ人の同時リクエストで食い違わせないよう、本人ごとに直列にする。
    let markdownUsed = 0;
    if (quota.markdownBytes !== null) {
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended('obsidian-import-quota:' || $1::text, 0))", [userId]);
      markdownUsed = await importedMarkdownBytes(client, userId);
    }
    const encoder = new TextEncoder();
    const seen = new Set<string>();
    for (const raw of items) {
      const valid = validateImportItem(raw);
      if ("reason" in valid) {
        result.skipped.push(valid);
        continue;
      }
      if (seen.has(valid.path)) {
        result.skipped.push({ path: valid.path, reason: "duplicate" });
        continue;
      }
      seen.add(valid.path);
      const bodyBytes = encoder.encode(valid.body).length;
      if (quota.markdownBytes !== null && markdownUsed + bodyBytes > quota.markdownBytes) {
        result.skipped.push({ path: valid.path, reason: "quota_exceeded" });
        continue;
      }
      const inserted = await client.query(
        `INSERT INTO documents
          (user_id, title, document_type, document_kind, post_format, excerpt, project_id, tags, aliases,
           publication_status, external_source, external_id, generated_at, created_at, updated_at)
         VALUES ($1::bigint, $2, 'draft', 'knowledge', 'article', $3, $4::bigint, $5::text[], $6::text[],
           'draft', $7, $8, NOW(), NOW(), NOW())
         ON CONFLICT (user_id, external_source, external_id)
           WHERE ((external_source IS NOT NULL) AND (external_id IS NOT NULL))
         DO NOTHING
         RETURNING id::text`,
        [userId, valid.title, valid.body, projectId, valid.tags, valid.aliases, OBSIDIAN_SOURCE, valid.path],
      );
      if (inserted.rows[0]) {
        result.created.push({ path: valid.path, id: String(inserted.rows[0].id) });
        markdownUsed += bodyBytes;
      }
      else result.skipped.push({ path: valid.path, reason: "exists" });
    }
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}
