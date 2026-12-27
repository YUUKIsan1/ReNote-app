import type { PoolClient } from "pg"
import { generateProjectInviteToken } from "./project-invites.ts"

type DB = Pick<PoolClient, "query">
export type ReviewShareAction = {
  id: string
  method: string
  commentId?: string
  input?: unknown
}
export class ReviewShareError extends Error {
  status: number
  code: string
  constructor(
    status = 404,
    code = "not_found",
    message = "このリンクは使えないか、期限が切れています",
  ) {
    super(message)
    this.status = status
    this.code = code
  }
}
const invalid = (): never => {
  throw new ReviewShareError(
    422,
    "validation_failed",
    "入力内容を確認してください",
  )
}
const object = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== "object" || Array.isArray(value))
    return invalid()
  return value as Record<string, unknown>
}
const length = (s: string) => Array.from(s).length
function text(value: unknown, max: number, multiline = false, empty = false) {
  if (
    typeof value !== "string" ||
    /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/u.test(value) ||
    (!multiline && value.includes("\n"))
  )
    return invalid()
  const result = value.trim()
  if ((!empty && !result) || length(result) > max) return invalid()
  return result
}
export function parseReviewComment(value: unknown, accountName?: string) {
  const input = object(value)
  if (
    typeof input.section_key !== "string" ||
    !/^(?:doc|b:[0-9a-f]{16}:[0-9]{1,3})$/.test(input.section_key)
  )
    return invalid()
  return {
    section_key: input.section_key,
    section_excerpt: text(input.section_excerpt ?? "", 120, true, true),
    author_name:
      accountName === undefined
        ? text(input.author_name, 40)
        : text(accountName, 80),
    body: text(input.body, 1000, true),
  }
}
export function parseReviewSettings(value: unknown, partial = false) {
  const input = object(value)
  if (
    (!partial || input.expires_in !== undefined) &&
    (typeof input.expires_in !== "string" ||
      !["7d", "30d", "never"].includes(input.expires_in))
  )
    return invalid()
  if (
    (!partial || input.allow_comments !== undefined) &&
    typeof input.allow_comments !== "boolean"
  )
    return invalid()
  if (input.reissue !== undefined && typeof input.reissue !== "boolean")
    return invalid()
  return {
    expires_in: input.expires_in as "7d" | "30d" | "never" | undefined,
    allow_comments: input.allow_comments as boolean | undefined,
    reissue: input.reissue === true,
  }
}
function checkId(id: string) {
  if (!/^[1-9][0-9]{0,18}$/.test(id) || BigInt(id) > 9223372036854775807n)
    throw new ReviewShareError()
}
async function available(db: DB) {
  const {
    rows: [row],
  } = await db.query(
    "SELECT to_regclass('public.document_review_shares') IS NOT NULL AND to_regclass('public.document_review_comments') IS NOT NULL AS ready",
  )
  if (!row?.ready) throw new ReviewShareError()
}
const commentFields = `c.id::text,c.section_key,c.section_excerpt,c.author_name,c.body,c.status,c.created_at,
  COALESCE(c.author_user_id=d.user_id,false) AS is_owner`
const shareFields =
  "id::text AS version,share_slug,allow_comments,expires_at,created_at,(expires_at IS NOT NULL AND expires_at <= clock_timestamp()) AS expired"
const active =
  "s.is_active AND (s.expires_at IS NULL OR s.expires_at > clock_timestamp()) AND NOT d.protection_enabled AND d.content_format='page'"

export async function publicReviewShare(db: DB, slug: string) {
  if (!/^[A-Za-z0-9]{24}$/.test(slug)) throw new ReviewShareError()
  await available(db)
  // One statement/snapshot: never pair a new protected title with old comments.
  const {
    rows: [row],
  } = await db.query(
    `SELECT d.title,d.excerpt AS body,d.updated_at,s.allow_comments,s.expires_at,
    json_build_object('display_name',u.display_name) AS author,
    COALESCE((SELECT json_agg(row_to_json(public_comment) ORDER BY public_comment.created_at,public_comment.id)
      FROM (SELECT ${commentFields} FROM document_review_comments c WHERE c.document_id=d.id AND c.share_id=s.id) public_comment),'[]') AS comments
    FROM document_review_shares s JOIN documents d ON d.id=s.document_id JOIN users u ON u.id=d.user_id
    WHERE s.share_slug=$1 AND ${active}`,
    [slug],
  )
  if (!row) throw new ReviewShareError()
  return row
}
async function ownerState(db: DB, user: string, id: string) {
  const {
    rows: [share],
  } = await db.query(
    `SELECT ${shareFields} FROM document_review_shares WHERE document_id=$1 AND user_id=$2 AND is_active`,
    [id, user],
  )
  const { rows: comments } = await db.query(
    `SELECT ${commentFields},c.resolved_at FROM document_review_comments c
    JOIN documents d ON d.id=c.document_id WHERE c.document_id=$1 AND d.user_id=$2 ORDER BY c.created_at,c.id`,
    [id, user],
  )
  return {
    share: share ?? null,
    comments,
    unresolved_count: comments.filter((c) => c.status === "open").length,
  }
}
// Called after taking the document lock. Each issuance gets a new identity,
// exposed only to the owner. Never use the capability URL as a precondition.
async function checkShareVersion(db: DB, action: ReviewShareAction) {
  const input = object(action.input ?? {})
  const {
    rows: [current],
  } = await db.query(
    "SELECT id::text AS version FROM document_review_shares WHERE document_id=$1 AND is_active FOR UPDATE",
    [action.id],
  )
  if (action.method === "POST" && input.reissue !== true) {
    if (input.expected_version !== undefined) return invalid()
    if (current)
      throw new ReviewShareError(
        409,
        "review_exists",
        "確認用リンクは発行済みです",
      )
    return
  }
  if (!current || current.version !== input.expected_version) {
    throw new ReviewShareError(
      409,
      "review_stale",
      "リンクが変更されました。最新の状態を確認してください",
    )
  }
}

export async function documentReviewShare(
  db: DB,
  user: string,
  action: ReviewShareAction,
) {
  checkId(action.id)
  if (action.commentId) checkId(action.commentId)
  await available(db)
  const writing = action.method !== "GET"
  await db.query(
    writing ? "BEGIN" : "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY",
  )
  try {
    const {
      rows: [doc],
    } = await db.query(
      `SELECT content_format,protection_enabled FROM documents WHERE id=$1 AND user_id=$2${writing ? " FOR UPDATE" : ""}`,
      [action.id, user],
    )
    if (!doc) throw new ReviewShareError()
    if (doc.protection_enabled || doc.content_format !== "page")
      throw new ReviewShareError(
        409,
        "review_unavailable",
        "このドキュメントでは確認用リンクを利用できません",
      )
    if (writing && !action.commentId) await checkShareVersion(db, action)
    if (action.commentId) {
      let result
      if (action.method === "DELETE")
        result = await db.query(
          "DELETE FROM document_review_comments WHERE document_id=$1 AND id=$2 RETURNING id",
          [action.id, action.commentId],
        )
      else {
        const status = object(action.input).status
        if (status !== "open" && status !== "resolved") return invalid()
        result = await db.query(
          `UPDATE document_review_comments SET status=$3,resolved_at=CASE WHEN $3='resolved' THEN clock_timestamp() ELSE NULL END WHERE document_id=$1 AND id=$2 RETURNING id`,
          [action.id, action.commentId, status],
        )
      }
      if (!result.rowCount) throw new ReviewShareError()
    } else if (action.method === "POST") {
      const input = parseReviewSettings(action.input)
      if (input.reissue) {
        await db.query(
          "UPDATE document_review_shares SET is_active=false,updated_at=clock_timestamp() WHERE document_id=$1 AND is_active",
          [action.id],
        )
      }
      let created = false
      for (let attempt = 0; attempt < 5 && !created; attempt++) {
        const result = await db.query(
          `INSERT INTO document_review_shares(document_id,user_id,share_slug,allow_comments,expires_at)
          VALUES($1,$2,$3,$4,CASE $5::text WHEN '7d' THEN clock_timestamp()+interval '7 days' WHEN '30d' THEN clock_timestamp()+interval '30 days' ELSE NULL END)
          ON CONFLICT(share_slug) DO NOTHING RETURNING id`,
          [
            action.id,
            user,
            generateProjectInviteToken(),
            input.allow_comments,
            input.expires_in,
          ],
        )
        created = Boolean(result.rowCount)
      }
      if (!created)
        throw new ReviewShareError(
          409,
          "review_conflict",
          "リンクを発行できませんでした。再度お試しください",
        )
    } else if (action.method === "PATCH") {
      const input = parseReviewSettings(action.input, true)
      const result = await db.query(
        `UPDATE document_review_shares SET allow_comments=COALESCE($2,allow_comments),
        expires_at=CASE WHEN $3::text IS NULL THEN expires_at WHEN $3='7d' THEN clock_timestamp()+interval '7 days' WHEN $3='30d' THEN clock_timestamp()+interval '30 days' ELSE NULL END,
        updated_at=clock_timestamp() WHERE document_id=$1 AND is_active
        AND (expires_at IS NULL OR expires_at > clock_timestamp()) RETURNING id`,
        [action.id, input.allow_comments ?? null, input.expires_in ?? null],
      )
      if (!result.rowCount) throw new ReviewShareError()
    } else if (action.method === "DELETE") {
      await db.query(
        "UPDATE document_review_shares SET is_active=false,updated_at=clock_timestamp() WHERE document_id=$1 AND is_active",
        [action.id],
      )
    }
    const state = await ownerState(db, user, action.id)
    await db.query("COMMIT")
    return state
  } catch (error) {
    await db.query("ROLLBACK")
    throw error
  }
}
export async function postReviewComment(
  db: DB,
  slug: string,
  input: unknown,
  subject: string | null,
) {
  if (!/^[A-Za-z0-9]{24}$/.test(slug)) throw new ReviewShareError()
  await available(db)
  await db.query("BEGIN")
  try {
    // Always document -> share, matching protection and owner operations.
    const found = await db.query(
      "SELECT document_id::text FROM document_review_shares WHERE share_slug=$1",
      [slug],
    )
    if (!found.rows[0]) throw new ReviewShareError()
    const id = found.rows[0].document_id
    await db.query("SELECT id FROM documents WHERE id=$1 FOR UPDATE", [id])
    const {
      rows: [share],
    } = await db.query(
      `SELECT s.id::text,d.user_id::text,s.allow_comments FROM document_review_shares s JOIN documents d ON d.id=s.document_id
      WHERE s.share_slug=$1 AND ${active} FOR UPDATE OF s`,
      [slug],
    )
    if (!share) throw new ReviewShareError()
    if (!share.allow_comments)
      throw new ReviewShareError(
        403,
        "comments_closed",
        "コメントは受け付けていません",
      )
    let author: { id: string; display_name: string } | undefined
    if (subject) {
      const result = await db.query(
        "SELECT id::text,display_name FROM users WHERE supabase_id=$1::uuid",
        [subject],
      )
      author = result.rows[0]
      if (!author)
        throw new ReviewShareError(401, "unauthorized", "認証が必要です")
    }
    const parsed = parseReviewComment(
      input,
      author ? (author.display_name ?? "") : undefined,
    )
    const {
      rows: [count],
    } = await db.query(
      "SELECT count(*)::int AS count FROM document_review_comments WHERE document_id=$1",
      [id],
    )
    if (count.count >= 200)
      throw new ReviewShareError(
        409,
        "comment_limit",
        "コメントは200件までです",
      )
    const {
      rows: [comment],
    } = await db.query(
      `INSERT INTO document_review_comments(share_id,document_id,section_key,section_excerpt,author_user_id,author_name,body)
      VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id::text,section_key,section_excerpt,author_name,body,status,created_at`,
      [
        share.id,
        id,
        parsed.section_key,
        parsed.section_excerpt,
        author?.id ?? null,
        parsed.author_name,
        parsed.body,
      ],
    )
    await db.query("COMMIT")
    return {
      ...comment,
      is_owner: Boolean(author && author.id === share.user_id),
    }
  } catch (error) {
    await db.query("ROLLBACK")
    throw error
  }
}
