import type { PoolClient } from "pg";
interface AuditBase {
  actorUserId: string;
  action: "bot.document_draft_created" | "bot.task_status_changed" | "bot.sheet_rows_appended" | "bot.document_appended";
  targetId: string;
  requestId: string;
}
export type AuditEntry = AuditBase & ({
  result: "success";
  targetType: "document" | "task";
  summary: {
    connection_id: string;
    changed: boolean;
    from_status?: "pending" | "in_progress";
    to_status?: "pending" | "in_progress";
    /** counts only; never cell values or body text. */
    row_count?: number;
    appended_bytes?: number;
  };
} | {
  result: "denied";
  targetType: "document" | "task" | "project";
  summary: { connection_id: string; changed: false; reason: "target_unavailable" };
});
/** Transaction-local and fail closed. Time/ID come from DB; never log submitted content. */
export async function recordAudit(
  client: Pick<PoolClient, "query">,
  entry: AuditEntry,
): Promise<void> {
  await client.query(
    `INSERT INTO audit_logs (actor_user_id,action,target_type,target_id,summary,request_id,source,result)
    VALUES ($1::bigint,$2,$3,$4::bigint,$5::jsonb,$6::uuid,'api',$7)`,
    [
      entry.actorUserId,
      entry.action,
      entry.targetType,
      entry.targetId,
      JSON.stringify(entry.summary),
      entry.requestId,
      entry.result,
    ],
  );
}
