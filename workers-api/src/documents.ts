import { recordDocumentRevision } from "./document-revisions.ts";
import { ProtectionError, protectionExpiry, requireProtectionAccess, type ProtectionAccess } from "./content-protection.ts";
import { CONTENT_KEY_VERSION, decryptContent, encryptContent } from "./content-protection-codec.ts";
import type { PoolClient, QueryResultRow } from "pg";
import { encodeCursor, type Cursor } from "./cursor.ts";
import { emitProductEvent } from "./events.ts";

export class OwnedProjectNotFoundError extends Error {
  constructor(id: string) {
    super(`Couldn't find Project with 'id'=${id}`);
    this.name = "OwnedProjectNotFoundError";
  }
}

export class DocumentNotFoundError extends Error {
  constructor(id: string) {
    super(`Couldn't find Document with 'id'=${id}`);
    this.name = "DocumentNotFoundError";
  }
}

export class DocumentConflictError extends Error {
  constructor() { super("別の端末で更新されています。手元の内容を残して、最新のドキュメントを確認してください。"); this.name = "DocumentConflictError"; }
}

export class DocumentValidationError extends Error {
  details: Record<string, string[]>;

  constructor(message: string, details: Record<string, string[]>) {
    super(message);
    this.name = "DocumentValidationError";
    this.details = details;
  }
}

export interface DocumentCreateInput {
  title?: unknown;
  document_type?: unknown;
  document_kind?: unknown;
  post_format?: unknown;
  excerpt?: unknown;
  slide_url?: unknown;
  project_id?: unknown;
  tags?: unknown;
  ship_on?: unknown;
}

export interface DocumentUpdateInput extends DocumentCreateInput {
  closed?: unknown;
  expected_updated_at?: unknown;
}

export interface DocumentListParams {
  q?: string;
  type?: string;
  documentKind?: string;
  projectId?: string;
  closed?: string;
  shipOn?: string;
  limit?: number;
  cursor?: Cursor;
  paginate: boolean;
}

const DOCUMENT_TYPES = new Set(["research", "draft", "code", "review"]);
const DOCUMENT_KINDS = new Set(["knowledge", "post"]);
const POST_FORMATS = new Set(["article", "slide"]);

function iso(value: unknown): string | null {
  if (value == null) return null;
  const date = value instanceof Date ? value : new Date(String(value));
  return date.toISOString().replace(/\.\d{3}Z$/, "Z");
}

export function sanitizeSqlLike(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/%/g, "\\%").replace(/_/g, "\\_");
}

function allowed(values: Set<string>, value?: string): string | null {
  const normalized = value?.trim() ?? "";
  return values.has(normalized) ? normalized : null;
}

function dateOnly(value: unknown): string | null {
  if (value == null) return null;
  if (value instanceof Date) {
    const month = String(value.getMonth() + 1).padStart(2, "0");
    const day = String(value.getDate()).padStart(2, "0");
    return `${value.getFullYear()}-${month}-${day}`;
  }
  const match = String(value).match(/^\d{4}-\d{2}-\d{2}/);
  return match ? match[0] : null;
}

function normalizedShipOn(raw: unknown): string | null {
  const value = raw == null ? "" : String(raw).trim();
  if (!value) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new DocumentValidationError("ship_onはYYYY-MM-DD形式で指定してください", { ship_on: ["はYYYY-MM-DD形式で指定してください"] });
  }
  const parsed = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
    throw new DocumentValidationError("ship_onはYYYY-MM-DD形式で指定してください", { ship_on: ["はYYYY-MM-DD形式で指定してください"] });
  }
  return value;
}

function resolvedShipOnFilter(raw: string | undefined, now: Date): string | null {
  const value = raw?.trim() ?? "";
  if (!value) return null;
  if (value === "today") {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Tokyo",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(now);
  }
  return /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : null;
}

function likePattern(q?: string): string | null {
  const query = q?.trim() ?? "";
  return query ? `%${sanitizeSqlLike(query)}%` : null;
}

function documentPayload(row: QueryResultRow) {
  return {
    id: String(row.id),
    title: row.title,
    document_type: row.document_type,
    content_format: row.content_format === "sheet" ? "sheet" as const : "page" as const,
    document_kind: row.document_kind,
    post_format: row.post_format,
    excerpt: row.protection_enabled ? "" : row.excerpt,
    ...(row.protection_enabled ? { protection_enabled: true, locked: true } : {}),
    slide_url: row.slide_url,
    generated_at: iso(row.generated_at),
    publication_status: row.publication_status,
    published_at: iso(row.published_at),
    closed_at: iso(row.closed_at),
    ship_on: dateOnly(row.ship_on),
    slug: row.slug,
    tags: Array.isArray(row.tags) ? row.tags : [],
    external_source: row.external_source,
    external_id: row.external_id,
    project: row.joined_project_id == null ? null : { id: String(row.joined_project_id), name: row.joined_project_name },
    source_task: row.joined_task_id == null ? null : {
      id: String(row.joined_task_id),
      title: row.joined_task_title,
      status: row.joined_task_status,
      delegation_type: row.joined_task_delegation_type,
      approved_at: iso(row.joined_task_approved_at),
    },
  };
}

function createAllowed(values: Set<string>, value: unknown, fallback: string): string {
  const normalized = value == null ? fallback : String(value);
  return values.has(normalized) ? normalized : fallback;
}

function normalizedTags(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const tags: string[] = [];
  for (const value of raw) {
    for (const part of String(value).split(/[,、\s]+/u)) {
      const tag = part.replace(/^#+/, "").normalize("NFC").toLowerCase().trim();
      if (!tag || !/^[\p{L}\p{N}_-]{1,32}$/u.test(tag) || tags.includes(tag)) continue;
      tags.push(tag);
      if (tags.length === 12) return tags;
    }
  }
  return tags;
}

function normalizedSlideUrl(raw: unknown): string | null {
  const value = raw == null ? "" : String(raw).trim();
  if (!value) return null;
  let url: URL;
  try { url = new URL(value); }
  catch {
    throw new DocumentValidationError("Slide url は有効なURLを指定してください", { slide_url: ["は有効なURLを指定してください"] });
  }
  if ((url.protocol !== "http:" && url.protocol !== "https:") || !url.hostname) {
    throw new DocumentValidationError("Slide url はhttp(s)の公開URLを指定してください", { slide_url: ["はhttp(s)の公開URLを指定してください"] });
  }
  return value;
}

export async function createDocument(client: PoolClient, userId: string, input: DocumentCreateInput) {
  await client.query("BEGIN");
  try {
    const title = input.title == null ? null : String(input.title).trim();
    if (!title) {
      throw new DocumentValidationError("Title can't be blank", { title: ["can't be blank"] });
    }
    const excerpt = input.excerpt == null ? "" : String(input.excerpt).trim();
    const slideUrl = normalizedSlideUrl(input.slide_url);
    const projectValue = input.project_id == null ? "" : String(input.project_id).trim();
    const projectId = projectValue || null;
    if (projectId) {
      if (!/^\d+$/.test(projectId) || BigInt(projectId) <= 0n) throw new OwnedProjectNotFoundError(projectId);
      const project = await client.query(
        "SELECT id FROM projects WHERE id = $1::bigint AND user_id = $2::bigint LIMIT 1",
        [projectId, userId],
      );
      if (!project.rows[0]) throw new OwnedProjectNotFoundError(projectId);
    }
    const inserted = await client.query(
      `INSERT INTO documents
        (user_id, title, document_type, document_kind, post_format, excerpt, slide_url, project_id, tags,
         publication_status, ship_on, generated_at, created_at, updated_at)
       VALUES ($1::bigint, $2, $3, $4, $5, $6, $7, $8::bigint, $9::text[], $10, $11::date, NOW(), NOW(), NOW())
       RETURNING id::text`,
      [
        userId, title,
        createAllowed(DOCUMENT_TYPES, input.document_type, "draft"),
        createAllowed(DOCUMENT_KINDS, input.document_kind, "knowledge"),
        createAllowed(POST_FORMATS, input.post_format, "article"),
        excerpt, slideUrl, projectId, normalizedTags(input.tags), "draft",
        normalizedShipOn(input.ship_on),
      ],
    );
    const payload = await queryDocumentShow(client, userId, inserted.rows[0].id);
    await client.query("COMMIT");
    await emitProductEvent(client, userId, "document_saved", {
      ...(projectId ? { project_id: String(projectId) } : {}),
      document_id: String(inserted.rows[0].id),
      save_kind: "content",
    });
    return payload;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

function hasOwn(input: DocumentUpdateInput, key: keyof DocumentUpdateInput): boolean {
  return Object.prototype.hasOwnProperty.call(input, key);
}

export function expectedDocumentVersion(input: DocumentUpdateInput): string | undefined {
  if (!hasOwn(input, "expected_updated_at")) return undefined;
  const raw = input.expected_updated_at;
  const date = typeof raw === "string" ? new Date(raw) : new Date(NaN);
  if (typeof raw !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?Z$/.test(raw)
    || !Number.isFinite(date.getTime()) || date.toISOString().slice(0, 19) !== raw.slice(0, 19)) {
    throw new DocumentValidationError("ドキュメントの取得時の版を確認してください。", { expected_updated_at: ["は取得時のUTC日時を指定してください"] });
  }
  return raw; // Keep PostgreSQL microseconds; Date serialization would truncate them.
}

export async function updateDocument(client: PoolClient, userId: string, documentId: string, input: DocumentUpdateInput, access?: ProtectionAccess) {
  const expectedVersion = expectedDocumentVersion(input);
  await client.query("BEGIN");
  try {
    if (!/^\d+$/.test(documentId) || BigInt(documentId) <= 0n) throw new DocumentNotFoundError(documentId);
    const locked = await client.query(
      `SELECT id::text, title, to_jsonb(documents)->>'content_format' AS content_format, document_type, document_kind, post_format, excerpt, slide_url,
        project_id::text, tags, publication_status, closed_at, ship_on, protection_enabled
       FROM documents
       WHERE id = $1::bigint AND user_id = $2::bigint
       LIMIT 1 FOR UPDATE`,
      [documentId, userId],
    );
    const current = locked.rows[0];
    if (!current) throw new DocumentNotFoundError(documentId);
    if (Object.hasOwn(input, 'content_format') || (current.content_format === 'sheet' && ['excerpt','document_kind','post_format','slide_url'].some(key => Object.hasOwn(input,key)))) {
      throw new DocumentValidationError('スプシの本文はテーブル画面から編集してください。形式や公開先は変更できません。', { sheet: ['はテーブル画面から編集してください'] });
    }

    const protectedEdit = current.protection_enabled && hasOwn(input, "excerpt");
    if (protectedEdit) requireProtectionAccess(access);
    const title = hasOwn(input, "title") ? String(input.title ?? "").trim() : String(current.title);
    if (!title) throw new DocumentValidationError("Title can't be blank", { title: ["can't be blank"] });
    const documentType = hasOwn(input, "document_type")
      ? createAllowed(DOCUMENT_TYPES, input.document_type, current.document_type) : current.document_type;
    const documentKind = hasOwn(input, "document_kind")
      ? createAllowed(DOCUMENT_KINDS, input.document_kind, current.document_kind) : current.document_kind;
    if (current.protection_enabled && documentKind === "post" && current.document_kind !== "post")
      throw new ProtectionError(409, "保護中のドキュメントは投稿にできません。");
    const postFormat = hasOwn(input, "post_format")
      ? createAllowed(POST_FORMATS, input.post_format, current.post_format) : current.post_format;
    const excerpt = hasOwn(input, "excerpt") ? String(input.excerpt ?? "").trim() : String(current.excerpt);
    const slideUrl = hasOwn(input, "slide_url") ? normalizedSlideUrl(input.slide_url) : current.slide_url;
    let projectId = current.project_id ?? null;
    if (hasOwn(input, "project_id")) {
      const projectValue = input.project_id == null ? "" : String(input.project_id).trim();
      projectId = projectValue || null;
      if (projectId) {
        if (!/^\d+$/.test(projectId) || BigInt(projectId) <= 0n) throw new OwnedProjectNotFoundError(projectId);
        const project = await client.query(
          "SELECT id FROM projects WHERE id = $1::bigint AND user_id = $2::bigint LIMIT 1",
          [projectId, userId],
        );
        if (!project.rows[0]) throw new OwnedProjectNotFoundError(projectId);
      }
    }
    const tags = hasOwn(input, "tags") ? normalizedTags(input.tags) : (Array.isArray(current.tags) ? current.tags : []);
    const closedAt = hasOwn(input, "closed")
      ? (input.closed === true || input.closed === "true" || input.closed === "1" || input.closed === 1
          ? (current.closed_at ?? new Date())
          : null)
      : current.closed_at;
    const shipOn = hasOwn(input, "ship_on") ? normalizedShipOn(input.ship_on) : (current.ship_on ?? null);
    if (current.publication_status === "published" && postFormat === "article" && !excerpt) {
      throw new DocumentValidationError("Excerpt can't be blank", { excerpt: ["can't be blank"] });
    }
    if (current.publication_status === "published" && postFormat === "slide" && !slideUrl) {
      throw new DocumentValidationError("Slide url をスライド投稿に設定してください", { slide_url: ["をスライド投稿に設定してください"] });
    }

    // Meaningful-loop counting distinguishes content edits from shelf/schedule
    // metadata; a save_kind is emitted only when a provided field's merged
    // value actually differs from the stored row.
    const contentChanged =
      title !== String(current.title) ||
      documentType !== current.document_type ||
      documentKind !== current.document_kind ||
      postFormat !== current.post_format ||
      excerpt !== String(current.excerpt) ||
      slideUrl !== (current.slide_url ?? null) ||
      JSON.stringify(tags) !== JSON.stringify(Array.isArray(current.tags) ? current.tags : []);
    const metadataChanged =
      (closedAt != null) !== (current.closed_at != null) ||
      (dateOnly(shipOn) ?? "") !== (dateOnly(current.ship_on) ?? "") ||
      String(projectId ?? "") !== String(current.project_id ?? "");
    const saveKind = contentChanged ? "content" : metadataChanged ? "metadata" : null;

    if (!current.protection_enabled && current.content_format !== "sheet"
      && (title !== current.title || excerpt !== current.excerpt)) {
      await recordDocumentRevision(client, userId, documentId, "manual");
    }
    const body = protectedEdit
      ? await encryptContent(access?.secret, { kind: "document", userId, id: String(current.id) }, excerpt)
      : excerpt;
    const changed = await client.query(
      `UPDATE documents SET title = $2, document_type = $3, document_kind = $4, post_format = $5,
        ${protectedEdit ? `excerpt_ciphertext = $6, protection_key_version = ${CONTENT_KEY_VERSION}` : "excerpt = $6"}, slide_url = $7, project_id = $8::bigint, tags = $9::text[], closed_at = $10,
        ship_on = $11::date, updated_at = ${expectedVersion ? "GREATEST(clock_timestamp() AT TIME ZONE 'UTC', updated_at + interval '1 microsecond')" : "NOW()"}
       WHERE id = $1::bigint${expectedVersion ? " AND updated_at = $12::timestamp RETURNING id" : ""}`,
      [documentId, title, documentType, documentKind, postFormat, body, slideUrl, projectId, tags, closedAt, shipOn, ...(expectedVersion ? [expectedVersion] : [])],
    );
    if (expectedVersion && changed.rowCount !== 1) throw new DocumentConflictError();
    const payload = await queryDocumentShow(client, userId, documentId, access);
    await client.query("COMMIT");
    if (saveKind) {
      await emitProductEvent(client, userId, "document_saved", {
        ...(projectId ? { project_id: String(projectId) } : {}),
        document_id: String(documentId),
        save_kind: saveKind,
      });
    }
    return payload;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

export async function deleteDocument(client: PoolClient, userId: string, documentId: string, access?: ProtectionAccess): Promise<void> {
  await client.query("BEGIN");
  try {
    if (!/^\d+$/.test(documentId) || BigInt(documentId) <= 0n) throw new DocumentNotFoundError(documentId);
    const locked = await client.query(
      `SELECT id::text, protection_enabled FROM documents
       WHERE id = $1::bigint AND user_id = $2::bigint
       LIMIT 1 FOR UPDATE`,
      [documentId, userId],
    );
    if (!locked.rows[0]) throw new DocumentNotFoundError(documentId);
    if (locked.rows[0].protection_enabled) requireProtectionAccess(access);
    await client.query(
      "DELETE FROM documents WHERE user_id = $1::bigint AND id = $2::bigint",
      [userId, documentId],
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

function parameterize(value: string): string {
  const replacements: Record<string, string> = {
    "ß": "ss", "æ": "ae", "œ": "oe", "ø": "o", "đ": "d", "ð": "d", "þ": "th", "ł": "l",
  };
  const transliterated = [...value.toLowerCase()].map((character) => replacements[character] ?? character).join("")
    .normalize("NFKD").replace(/\p{Mark}+/gu, "");
  return transliterated.replace(/[^a-z0-9_-]+/g, "-").replace(/-+/g, "-").replace(/^-+|-+$/g, "");
}

export async function publishDocument(client: PoolClient, userId: string, documentId: string, onPublished?: () => void) {
  let changed = false;
  let result;
  await client.query("BEGIN");
  try {
    if (!/^\d+$/.test(documentId) || BigInt(documentId) <= 0n) throw new DocumentNotFoundError(documentId);
    const locked = await client.query(
      `SELECT d.id::text, d.title, to_jsonb(d)->>'content_format' AS content_format, d.post_format, d.excerpt, d.slide_url, d.publication_status,
        d.published_at, d.slug, u.username, d.protection_enabled
       FROM documents d JOIN users u ON u.id = d.user_id
       WHERE d.id = $1::bigint AND d.user_id = $2::bigint
       LIMIT 1 FOR UPDATE OF d`,
      [documentId, userId],
    );
    const document = locked.rows[0];
    if (!document) throw new DocumentNotFoundError(documentId);
    if (document.protection_enabled) throw new ProtectionError(409, "保護中のドキュメントは公開できません。");
    if (document.content_format === 'sheet') throw new DocumentValidationError('スプシは公開できません。素材と下書きの管理に使用してください。', { sheet: ['は非公開です'] });

    let slug = document.slug as string | null;
    if (document.publication_status !== "published") {
      if (document.post_format === "article" && !String(document.excerpt ?? "").trim()) {
        throw new DocumentValidationError("Excerpt can't be blank", { excerpt: ["can't be blank"] });
      }
      const slideUrl = normalizedSlideUrl(document.slide_url);
      if (document.post_format === "slide" && !slideUrl) {
        throw new DocumentValidationError("Slide url をスライド投稿に設定してください", { slide_url: ["をスライド投稿に設定してください"] });
      }
      const titlePart = parameterize(String(document.title)) || "post";
      slug = `${document.username}-${titlePart}-${documentId}`;
      await client.query(
        `UPDATE documents SET document_kind = 'post', publication_status = 'published',
          published_at = NOW(), slug = $2, updated_at = NOW()
         WHERE id = $1::bigint`,
        [documentId, slug],
      );
      changed = true;
    }
    const payload = await queryDocumentShow(client, userId, documentId);
    await client.query("COMMIT");
    result = { ...payload, public_url: `/p/${slug}` };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
  if (changed) onPublished?.();
  return result;
}

// A stored link can outlive a move on either side. Resolve it at read time, including two unassigned rows.
export const DOCUMENT_TASK_JOIN = `LEFT JOIN tasks t ON t.id = d.source_task_id AND t.user_id = d.user_id
  AND t.project_id IS NOT DISTINCT FROM d.project_id`;

export async function queryDocuments(client: PoolClient, userId: string, params: DocumentListParams) {
  if (params.projectId) {
    const owned = await client.query(
      "SELECT id FROM projects WHERE id = $1::bigint AND user_id = $2::bigint LIMIT 1",
      [params.projectId, userId],
    );
    if (!owned.rows[0]) throw new OwnedProjectNotFoundError(params.projectId);
  }

  const pageLimit = params.paginate ? (params.limit ?? 50) : 2147483647;
  const values: unknown[] = [
    userId,
    likePattern(params.q),
    allowed(DOCUMENT_TYPES, params.type),
    allowed(DOCUMENT_KINDS, params.documentKind),
    params.projectId ?? null,
    params.paginate ? params.cursor?.timestamp ?? null : null,
    params.paginate ? params.cursor?.id ?? null : null,
    params.paginate ? pageLimit + 1 : pageLimit,
    params.closed === "only" ? "only" : params.closed === "include" ? "include" : "exclude",
    resolvedShipOnFilter(params.shipOn, new Date()),
  ];

  const result = await client.query(
    `SELECT d.id, d.title, to_jsonb(d)->>'content_format' AS content_format, d.document_type, d.document_kind, d.post_format, d.excerpt,
      d.slide_url, d.generated_at, d.publication_status, d.published_at, d.slug, d.tags,
      d.external_source, d.external_id, d.protection_enabled,
      d.closed_at, d.ship_on, CURRENT_TIMESTAMP AS _read_at,
      to_char(d.generated_at, 'YYYY-MM-DD"T"HH24:MI:SS.US') || 'Z' AS cursor_generated_at,
      p.id AS joined_project_id, p.name AS joined_project_name,
      t.id AS joined_task_id, t.title AS joined_task_title, t.status AS joined_task_status,
      t.delegation_type AS joined_task_delegation_type, t.approved_at AS joined_task_approved_at
     FROM documents d
     LEFT JOIN projects p ON p.id = d.project_id
     ${DOCUMENT_TASK_JOIN}
     WHERE d.user_id = $1
       AND ($2::text IS NULL OR d.title ILIKE $2 OR (NOT d.protection_enabled AND d.excerpt ILIKE $2))
       AND ($3::text IS NULL OR d.document_type = $3)
       AND ($4::text IS NULL OR d.document_kind = $4)
       AND ($5::bigint IS NULL OR d.project_id = $5)
       AND ($6::timestamp IS NULL OR (d.generated_at, d.id) < ($6::timestamp, $7::bigint))
       AND ($9::text = 'include'
         OR ($9::text = 'only' AND d.closed_at IS NOT NULL)
         OR ($9::text = 'exclude' AND d.closed_at IS NULL))
       AND ($10::date IS NULL OR d.ship_on = $10::date)
     ORDER BY d.generated_at DESC, d.id DESC
     LIMIT $8`,
    values,
  );

  const hasMore = params.paginate && result.rows.length > pageLimit;
  const rows = hasMore ? result.rows.slice(0, pageLimit) : result.rows;
  const last = rows.at(-1);
  return {
    documents: rows.map(documentPayload),
    next_cursor: hasMore && last ? encodeCursor(last.cursor_generated_at, String(last.id)) : null,
  };
}

export async function queryMeLite(client: PoolClient, userId: string) {
  const result = await client.query(
    "SELECT avatar_url, username FROM users WHERE id = $1::bigint LIMIT 1",
    [userId],
  );
  const row = result.rows[0];
  if (!row) return null;
  const initials = String(row.username ?? "").slice(0, 2).toUpperCase() || "U";
  return { user: { avatar_url: row.avatar_url, initials } };
}

export async function queryDocumentShow(client: PoolClient, userId: string, documentId: string, access?: ProtectionAccess) {
  if (!/^\d+$/.test(documentId) || BigInt(documentId) <= 0n) {
    throw new DocumentNotFoundError(documentId);
  }

  const result = await client.query(
    `SELECT d.id, d.title, to_jsonb(d)->>'content_format' AS content_format, d.document_type, d.document_kind, d.post_format, d.excerpt,
      d.slide_url, d.generated_at, d.publication_status, d.published_at, d.slug, d.tags,
      d.external_source, d.external_id, d.protection_enabled,
      d.closed_at, d.ship_on, d.excerpt_ciphertext, d.protection_key_version,
      to_char(d.updated_at, 'YYYY-MM-DD"T"HH24:MI:SS.US') || 'Z' AS saved_version, CURRENT_TIMESTAMP AS _read_at,
      p.id AS joined_project_id, p.name AS joined_project_name,
      t.id AS joined_task_id, t.title AS joined_task_title, t.status AS joined_task_status,
      t.delegation_type AS joined_task_delegation_type, t.approved_at AS joined_task_approved_at
     FROM documents d
     LEFT JOIN projects p ON p.id = d.project_id
     ${DOCUMENT_TASK_JOIN}
     WHERE d.user_id = $1::bigint AND d.id = $2::bigint
     LIMIT 1`,
    [userId, documentId],
  );
  const row = result.rows[0];
  if (!row) throw new DocumentNotFoundError(documentId);

  const base = documentPayload(row);
  const content = await documentBody(row, userId, access);

  return {
    document: {
      ...base,
      ...content,
      excerpt: content.body,
      updated_at: typeof row.saved_version === "string" ? row.saved_version : iso(row.updated_at),
    },
  };
}

async function documentBody(row: QueryResultRow, userId: string, access?: ProtectionAccess) {
  if (!row.protection_enabled) return { body: row.excerpt };
  const expires = protectionExpiry(access);
  if (!expires) return { body: "", locked: true, protection_enabled: true };
  const body = await decryptContent(access?.secret, { kind: "document", userId, id: String(row.id) },
    row.excerpt_ciphertext, row.protection_key_version);
  return { body, locked: false, protection_enabled: true, unlocked_until: expires };
}

function yamlValue(value: unknown): string {
  if (value == null) return "null";
  if (value === true || value === false) return String(value);
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return JSON.stringify(String(value));
}

function yamlId(value: unknown): string {
  return value == null ? "null" : String(value);
}

function presentText(value: unknown): string | null {
  const text = value == null ? "" : String(value);
  return text.trim() ? text : null;
}

function documentMarkdown(row: QueryResultRow, now: Date) {
  const generatedAt = iso(row.generated_at);
  const projectName = presentText(row.joined_project_name);
  const sourceTaskTitle = presentText(row.joined_task_title);
  const frontmatter = [
    "---",
    `renote_id: ${yamlValue(`document_${row.id}`)}`,
    `renote_type: ${yamlValue("document")}`,
    `document_id: ${yamlId(row.id)}`,
    `document_type: ${yamlValue(row.document_type)}`,
    `title: ${yamlValue(row.title)}`,
    `project_id: ${yamlId(row.joined_project_id ?? row.project_id)}`,
    `project_name: ${projectName ? yamlValue(projectName) : "null"}`,
    `source_task_id: ${yamlId(row.joined_task_id)}`,
    `source_task_title: ${sourceTaskTitle ? yamlValue(sourceTaskTitle) : "null"}`,
    `generated_at: ${generatedAt ? yamlValue(generatedAt) : "null"}`,
    `exported_at: ${yamlValue(iso(now))}`,
    "---",
    "",
  ].join("\n");
  const body = presentText(row.excerpt) ?? "_本文はまだありません。_";
  const properties = [
    `- Type: ${row.document_type}`,
    `- Project: ${projectName ?? "none"}`,
    `- Source task: ${sourceTaskTitle ?? "none"}`,
    `- Generated at: ${generatedAt}`,
  ].join("\n");
  return [
    frontmatter,
    `# ${row.title}`,
    "",
    "## Summary",
    "",
    body,
    "",
    "## Properties",
    "",
    properties,
  ].join("\n");
}

export async function queryDocumentMarkdown(client: PoolClient, userId: string, documentId: string, now = new Date(), access?: ProtectionAccess) {
  if (!/^\d+$/.test(documentId) || BigInt(documentId) <= 0n) {
    throw new DocumentNotFoundError(documentId);
  }

  const result = await client.query(
    `SELECT d.id, d.title, to_jsonb(d)->>'content_format' AS content_format, d.document_type, d.excerpt, d.generated_at, d.project_id, d.protection_enabled, d.excerpt_ciphertext, d.protection_key_version,
      p.id AS joined_project_id, p.name AS joined_project_name,
      t.id AS joined_task_id, t.title AS joined_task_title, CURRENT_TIMESTAMP AS _read_at
     FROM documents d
     LEFT JOIN projects p ON p.id = d.project_id
     ${DOCUMENT_TASK_JOIN}
     WHERE d.user_id = $1::bigint AND d.id = $2::bigint
     LIMIT 1`,
    [userId, documentId],
  );
  const row = result.rows[0];
  if (!row) throw new DocumentNotFoundError(documentId);

  const content = await documentBody(row, userId, access);
  if (content.locked) return { ...content, title: row.title, markdown: "", filename: `document-${row.id}.md` };
  return { markdown: documentMarkdown({ ...row, excerpt: content.body }, now), filename: `document-${row.id}.md` };
}

/**
 * wiki リンク（[[...]]）の解決に使う、本人の Document の索引。
 * - 本人（user_id）の Document だけ。Project のメンバーや共有相手の Document は含めない。
 * - 本文は返さない。id・タイトル・Obsidian 取り込み時の相対パスだけ。
 */
export const DOCUMENT_LINK_INDEX_LIMIT = 2000;

export async function queryDocumentLinkIndex(client: PoolClient, userId: string) {
  const { rows } = await client.query(
    `SELECT d.id::text AS id, d.title,
       CASE WHEN d.external_source = 'obsidian' THEN d.external_id ELSE NULL END AS path,
       d.aliases
     FROM documents d
     WHERE d.user_id = $1::bigint
     ORDER BY d.generated_at DESC, d.id DESC
     LIMIT $2`,
    [userId, DOCUMENT_LINK_INDEX_LIMIT + 1],
  );
  const truncated = rows.length > DOCUMENT_LINK_INDEX_LIMIT;
  return {
    documents: rows.slice(0, DOCUMENT_LINK_INDEX_LIMIT).map((row) => ({
      id: String(row.id),
      title: String(row.title ?? ""),
      path: typeof row.path === "string" && row.path ? row.path : null,
      aliases: Array.isArray(row.aliases) ? row.aliases.filter((a: unknown) => typeof a === "string") : [],
    })),
    truncated,
  };
}
