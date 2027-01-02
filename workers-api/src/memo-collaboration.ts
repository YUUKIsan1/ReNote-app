import { nonCalendarMemoSql } from "./memos.ts";
import type { PoolClient } from "pg";

export class MemoCollaborationNotFoundError extends Error {
  constructor() { super("Couldn't find Memo"); this.name = "MemoCollaborationNotFoundError"; }
}

export class MemoCommentValidationError extends Error {
  constructor() { super("コメントは1文字以上1000文字以内で入力してください"); this.name = "MemoCommentValidationError"; }
}

function person(row: Record<string, unknown>) {
  const username = String(row.username ?? "");
  return { id: String(row.author_id), username, public_id: row.public_id,
    initials: [...username].slice(0, 2).join("").toUpperCase() || "U" };
}

function comment(row: Record<string, unknown>) {
  const value = row.created_at;
  const createdAt = value instanceof Date ? value.toISOString() : String(value);
  return { id: String(row.id), body: row.body, created_at: createdAt, author: person(row) };
}

async function assertAccessibleMemo(client: PoolClient, userId: string, memoId: string) {
  const result = await client.query(`SELECT m.id FROM memos m
    WHERE m.id = $1::bigint AND ${nonCalendarMemoSql("m")} AND (m.user_id = $2::bigint OR EXISTS (
      SELECT 1 FROM memo_shares ms WHERE ms.memo_id = m.id AND ms.user_id = $2::bigint
    )) LIMIT 1`, [memoId, userId]);
  if (!result.rows[0]) throw new MemoCollaborationNotFoundError();
}

export async function addMemoChannels(client: PoolClient, userId: string, memoId: string, channelIds: string[]) {
  const owned = await client.query(`SELECT id FROM memos WHERE id = $1::bigint AND user_id = $2::bigint AND NOT protection_enabled AND ${nonCalendarMemoSql("memos")} LIMIT 1`, [memoId, userId]);
  if (!owned.rows[0]) throw new MemoCollaborationNotFoundError();
  if (channelIds.length === 0) return { data: [] };
  const result = await client.query(`INSERT INTO memo_channels (memo_id, channel_id, source, created_at, updated_at)
    SELECT $1::bigint, c.id, 'user', NOW(), NOW() FROM channels c
    WHERE EXISTS (SELECT 1 FROM memos m WHERE m.id=$1 AND m.user_id=$2 AND NOT m.protection_enabled FOR UPDATE)
      AND c.id = ANY($3::bigint[]) AND (c.user_id = $2::bigint OR EXISTS (
      SELECT 1 FROM channel_memberships cm WHERE cm.channel_id = c.id AND cm.user_id = $2::bigint
    ))
    ON CONFLICT (memo_id, channel_id) DO UPDATE SET
      source = CASE WHEN memo_channels.source = 'ai_suggested' THEN 'ai_approved' ELSE 'user' END,
      confidence = CASE WHEN memo_channels.source = 'ai_suggested' THEN memo_channels.confidence ELSE NULL END,
      updated_at = NOW()
    RETURNING id, memo_id, channel_id, source, confidence`, [memoId, userId, channelIds]);
  return { data: result.rows.map((row) => ({ id: Number(row.id), memo_id: String(row.memo_id), channel_id: Number(row.channel_id),
    source: row.source, confidence: row.confidence == null ? null : Number(row.confidence) })) };
}

export async function deleteMemoChannel(client: PoolClient, userId: string, memoId: string, channelId: string) {
  const result = await client.query(`DELETE FROM memo_channels mc USING memos m
    WHERE mc.memo_id = $1::bigint AND mc.channel_id = $2::bigint AND m.id = mc.memo_id
      AND m.user_id = $3::bigint AND ${nonCalendarMemoSql("m")} RETURNING mc.id`, [memoId, channelId, userId]);
  if (!result.rows[0]) throw new MemoCollaborationNotFoundError();
}

export async function listMemoComments(client: PoolClient, userId: string, memoId: string) {
  await assertAccessibleMemo(client, userId, memoId);
  const result = await client.query(`SELECT mc.id, mc.body, mc.created_at, u.id AS author_id, u.username, u.public_id
    FROM memo_comments mc JOIN users u ON u.id = mc.author_id
    WHERE mc.memo_id = $1::bigint ORDER BY mc.created_at ASC`, [memoId]);
  return { comments: result.rows.map(comment) };
}

export async function createMemoComment(client: PoolClient, userId: string, memoId: string, rawBody: unknown) {
  const body = typeof rawBody === "string" ? rawBody.trim() : "";
  if ([...body].length < 1 || [...body].length > 1000) throw new MemoCommentValidationError();
  await assertAccessibleMemo(client, userId, memoId);
  const result = await client.query(`WITH inserted AS (
      INSERT INTO memo_comments (memo_id, author_id, body, created_at, updated_at)
      VALUES ($1::bigint, $2::bigint, $3, NOW(), NOW())
      RETURNING id, body, created_at, author_id
    )
    SELECT i.id, i.body, i.created_at, i.author_id, u.username, u.public_id
    FROM inserted i JOIN users u ON u.id = i.author_id`, [memoId, userId, body]);
  return { comment: comment(result.rows[0]) };
}
