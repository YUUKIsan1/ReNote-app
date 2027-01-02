import { nonCalendarMemoSql } from "./memos.ts";
import type { PoolClient } from "pg";

export class MemoShareNotFoundError extends Error {
  constructor() { super("Couldn't find MemoShare"); this.name = "MemoShareNotFoundError"; }
}

export class MemoShareCreateDisabledError extends Error {
  constructor() { super("メモの個別共有はプロジェクト共有へ移行中です"); this.name = "MemoShareCreateDisabledError"; }
}

async function assertOwnedMemo(client: PoolClient, userId: string, memoId: string) {
  const result = await client.query(`SELECT id FROM memos WHERE id = $1::bigint AND user_id = $2::bigint AND NOT protection_enabled AND ${nonCalendarMemoSql("memos")} LIMIT 1`, [memoId, userId]);
  if (!result.rows[0]) throw new MemoShareNotFoundError();
}

export async function queryMemoShares(client: PoolClient, userId: string, memoId: string) {
  await assertOwnedMemo(client, userId, memoId);
  const result = await client.query(`SELECT ms.id, u.id AS user_id, u.username, u.public_id
    FROM memo_shares ms JOIN users u ON u.id = ms.user_id
    WHERE ms.memo_id = $1::bigint ORDER BY ms.created_at ASC`, [memoId]);
  return { shares: result.rows.map((row) => ({
    id: String(row.id),
    user: { id: String(row.user_id), username: row.username, public_id: row.public_id,
      initials: [...String(row.username ?? "")].slice(0, 2).join("").toUpperCase() || "U" },
  })) };
}

export async function rejectMemoShareCreation(client: PoolClient, userId: string, memoId: string): Promise<never> {
  await assertOwnedMemo(client, userId, memoId);
  throw new MemoShareCreateDisabledError();
}

export async function deleteMemoShare(client: PoolClient, userId: string, memoId: string, shareId: string) {
  const result = await client.query(`DELETE FROM memo_shares ms USING memos m
    WHERE ms.id = $1::bigint AND ms.memo_id = $2::bigint AND m.id = ms.memo_id
      AND m.user_id = $3::bigint AND ${nonCalendarMemoSql("m")} RETURNING ms.id`, [shareId, memoId, userId]);
  if (!result.rows[0]) throw new MemoShareNotFoundError();
}
