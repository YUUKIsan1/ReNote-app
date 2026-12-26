import type { PoolClient } from "pg";
import type { AuthenticatedSession, BotSession } from "./types.ts";
import { CONTENT_KEY_VERSION, decryptContent, encryptContent, type ContentKind } from "./content-protection-codec.ts";

export type ProtectionAccess = { session: AuthenticatedSession | BotSession; secret?: string };
export class ProtectionError extends Error {
  readonly status: 403 | 404 | 409 | 422;
  constructor(status: ProtectionError["status"], message: string) { super(message); this.status = status; }
  get code() {
    return { 403: "protection_locked", 404: "not_found", 409: "protection_conflict", 422: "invalid_protection" }[this.status];
  }
}

export function protectionExpiry(access?: ProtectionAccess, now = Date.now()) {
  const session = access?.session;
  const auth = session?.kind === "browser" && session.authentication;
  if (!auth || auth.aal !== "aal2") return 0;
  let expires = 0;
  for (const { method, timestamp } of auth.methods) {
    const time = timestamp * 1000;
    if (method === "totp" && Number.isSafeInteger(timestamp) && time <= now && time + 600_000 > now)
      expires = Math.max(expires, time + 600_000);
  }
  return expires;
}

export function requireProtectionAccess(access?: ProtectionAccess): asserts access is ProtectionAccess {
  if (!protectionExpiry(access)) throw new ProtectionError(403, "認証アプリで再認証してください。");
}

export async function listProtected(client: PoolClient, userId: string) {
  const result = await client.query(`SELECT 'document' AS kind, id::text, title, protected_at
    FROM documents WHERE user_id=$1 AND protection_enabled
    UNION ALL SELECT 'memo', id::text, protection_label, protected_at
    FROM memos WHERE user_id=$1 AND protection_enabled ORDER BY protected_at DESC, kind, id`, [userId]);
  return { items: result.rows };
}

export async function changeProtection(client: PoolClient, userId: string, kind: ContentKind,
  id: string, input: { enabled?: unknown; protection_label?: unknown }, access?: ProtectionAccess) {
  requireProtectionAccess(access);
  const { enabled } = input;
  if (typeof enabled !== "boolean") throw new ProtectionError(422, "保護状態を指定してください。");
  const label = typeof input.protection_label === "string" ? input.protection_label.trim() : "";
  if (kind === "memo" && enabled && (!label || [...label].length > 60))
    throw new ProtectionError(422, "保護用のタイトルを1〜60文字で入力してください。");
  await client.query("BEGIN");
  try {
    const { rows: [row] } = await client.query(kind === "document"
      ? `SELECT id::text, protection_enabled, protection_key_version, excerpt AS body, excerpt_ciphertext AS ciphertext,
           content_format, publication_status FROM documents WHERE user_id=$1 AND id=$2 FOR UPDATE`
      : `SELECT id::text, protection_enabled, protection_key_version, memo_text AS body, memo_text_ciphertext AS ciphertext,
           calendar_list_id, calendar_event_id FROM memos WHERE user_id=$1 AND id=$2 FOR UPDATE`, [userId, id]);
    if (!row) throw new ProtectionError(404, "対象が見つかりません。");
    if (enabled && kind === "document") {
      if (row.content_format !== "page") throw new ProtectionError(409, "スプシは保護できません。");
      if (row.publication_status !== "draft") throw new ProtectionError(409, "公開中のドキュメントは保護できません。");
    }
    if (enabled && kind === "memo") {
      if (row.calendar_list_id || row.calendar_event_id) throw new ProtectionError(409, "カレンダーのメモは保護できません。");
      const shared = await client.query(`SELECT 1 FROM memo_shares WHERE memo_id=$1
        UNION ALL SELECT 1 FROM memo_channels WHERE memo_id=$1 AND source IN ('user','ai_approved') LIMIT 1`, [id]);
      if (shared.rows.length) throw new ProtectionError(409, "共有中のメモは保護できません。共有を解除してください。");
    }
    requireProtectionAccess(access);
    if (row.protection_enabled !== enabled) {
      const target = { userId, kind, id: row.id };
      const ciphertext = enabled ? await encryptContent(access.secret, target, row.body) : null;
      const plain = enabled ? "" : await decryptContent(access.secret, target, row.ciphertext, row.protection_key_version);
      const params = [userId, id, enabled, ciphertext, enabled ? CONTENT_KEY_VERSION : null, plain];
      if (kind === "document") {
        await client.query(`UPDATE documents SET protection_enabled=$3, excerpt_ciphertext=$4, protection_key_version=$5,
          excerpt=$6, protected_at=CASE WHEN $3 THEN now() END, updated_at=clock_timestamp() WHERE user_id=$1 AND id=$2`, params);
      } else {
        if (enabled) {
          // PostgreSQL evaluates SET against the old row. Delegation can use an earlier
          // suggestion, and the task snapshot and live memo can each have changed since.
          await client.query(`UPDATE tasks t SET
            source_memo_text_redacted = t.source_memo_text <> '', source_memo_text = '',
            title = CASE WHEN t.title IN (
              left(t.source_memo_text, 36), left(m.memo_text, 36), m.ai_suggestion->>'suggested_title'
            ) THEN $3 ELSE t.title END,
            updated_at = clock_timestamp()
            FROM memos m WHERE m.user_id=$1 AND m.id=$2
              AND t.user_id=m.user_id AND t.source_memo_id=m.id`, [userId, id, label]);
        } else {
          await client.query(`UPDATE tasks SET
            source_memo_text = CASE WHEN source_memo_text='' THEN $3 ELSE source_memo_text END,
            source_memo_text_redacted = false, updated_at = clock_timestamp()
            WHERE user_id=$1 AND source_memo_id=$2 AND source_memo_text_redacted`, [userId, id, plain]);
        }
        await client.query(`UPDATE memos SET protection_enabled=$3, memo_text_ciphertext=$4, protection_key_version=$5,
          memo_text=$6, protection_label=$7, ai_suggestion='{}'::jsonb, protected_at=CASE WHEN $3 THEN now() END,
          updated_at=clock_timestamp() WHERE user_id=$1 AND id=$2`, [...params, enabled ? label : null]);
      }
    }
    await client.query("COMMIT");
    return { protection_enabled: enabled };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}
