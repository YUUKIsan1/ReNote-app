import type { PoolClient } from "pg";

// Resolve the installed schema within the caller's transaction. Never cache
// this across pooled sessions or fall back on a database error.
export async function botVisibility(client: Pick<PoolClient,"query">) {
  const schema = await client.query(`SELECT to_regprocedure('public.context_document_visible(bigint,bigint)') IS NOT NULL AS lineage`);
  const installed = schema.rows[0]?.lineage === true;
  const task = (alias: "t"|"s"|"st") => installed
    ? `public.context_task_visible(${alias}.user_id,${alias}.id)`
    : `NOT ${alias}.source_memo_text_redacted`;
  const document = (alias: "d"|"s"|"sd"|"result"|"documents"|"m") => {
    const direct = `NOT ${alias}.protection_enabled AND ${alias}.closed_at IS NULL`;
    // Sheets are not pack material. Keep their existing read/append path
    // without exposing a sheet linked to a protected task.
    return installed ? `(${direct} AND CASE WHEN ${alias}.content_format='sheet'
      THEN (${alias}.source_task_id IS NULL OR public.context_task_visible(${alias}.user_id,${alias}.source_task_id))
      ELSE public.context_document_visible(${alias}.user_id,${alias}.id) END)` : direct;
  };
  const source = (kind: "task"|"document") => kind==="task" ? task("s") : document("s");
  // Apply before counting and LIMIT. An unavailable attachment alone does
  // not hide an otherwise valid request. Its live reference is omitted.
  const request = (r: "r"|"bot_requests") => installed ? `
    AND (${r}.source_task_id IS NULL OR public.context_task_visible(${r}.user_id,${r}.source_task_id))
    AND (${r}.source_document_id IS NULL OR public.context_document_visible(${r}.user_id,${r}.source_document_id))
    AND (${r}.operation<>'create_document_draft' OR ${r}.result_id IS NULL
      OR public.context_document_visible(${r}.user_id,${r}.result_id))` : "";
  return { task, document, source, request };
}
