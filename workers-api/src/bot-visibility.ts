import type { PoolClient } from "pg";

// Resolve the installed schema within the caller's transaction. Never cache
// this across pooled sessions or fall back on a database error.
export async function botVisibility(client: Pick<PoolClient,"query">) {
  const schema = await client.query(`SELECT to_regprocedure('public.context_document_visible(bigint,bigint)') IS NOT NULL AS lineage,
    EXISTS (SELECT FROM pg_attribute WHERE attrelid=to_regclass('public.bot_requests')
      AND attname='context_delivery_tracked' AND NOT attisdropped) AS tracked,
    EXISTS (SELECT FROM pg_attribute WHERE attrelid=to_regclass('public.bot_requests')
      AND attname='source_attachment' AND NOT attisdropped) AS attachment`);
  const installed = schema.rows[0]?.lineage === true;
  const task = (alias: "t"|"s"|"st") => installed
    ? `public.context_task_visible(${alias}.user_id,${alias}.id)`
    : `NOT ${alias}.source_memo_text_redacted`;
  const document = (alias: "d"|"s"|"sd"|"result"|"documents"|"m") => {
    const direct = `NOT ${alias}.protection_enabled AND ${alias}.closed_at IS NULL`;
    return installed ? `(${direct} AND public.context_source_document_visible(${alias}.user_id,${alias}.id))` : direct;
  };
  const draft = installed ? " AND public.context_document_visible(d.user_id,d.id)" : "";
  const source = (kind: "task"|"document") => kind==="task" ? task("s") : document("s");
  // Apply before counting and LIMIT. An unavailable attachment alone does
  // not hide an otherwise valid request. Its live reference is omitted.
  const request = (r: "r"|"bot_requests") => installed ? `
    AND (${r}.source_task_id IS NULL OR public.context_task_visible(${r}.user_id,${r}.source_task_id))
    AND (${r}.source_document_id IS NULL OR public.context_source_document_visible(${r}.user_id,${r}.source_document_id,${r}.state='completed'))` : "";
  // Owner receipts outlive the result. Do not broaden client delivery.
  const delivery = installed ? `${request("bot_requests")}
    AND (bot_requests.operation<>'create_document_draft' OR bot_requests.result_id IS NULL
      OR public.context_document_visible(bot_requests.user_id,bot_requests.result_id))` : "";
  const attachment = `CASE WHEN r.source_snapshot IS NULL THEN 'none'
    WHEN r.source_kind='document' THEN 'body'
    WHEN ${schema.rows[0]?.attachment ? "r.source_attachment='body'" : "false"} THEN 'body'
    ELSE 'title' END`;
  return { attachment, storesAttachment:schema.rows[0]?.attachment===true, task, document, source, request, draft, delivery, tracked: installed && schema.rows[0]?.tracked === true };
}
