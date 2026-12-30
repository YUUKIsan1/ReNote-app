import { bytes, reserveUsage, reserveChecked, skipInference, finishUsage, type Meter } from "./ai-usage.ts";
import type { PoolClient } from "pg";
import type { DraftCheck } from "../../shared/draft-quality.ts";
import { withBotManagementDb } from "./bot-management-db.ts";
import { contextPacksEnabled, mcpBotRequestsEnabled } from "./bot-controls.ts";
import { assessDraft, type DraftInput } from "./draft-quality-rules.ts";
import type { Env } from "./types.ts";

type Client = Pick<PoolClient,"query">;
type Receipt = { kind:string; id:string; version:string; spans:number[][]; previous?:boolean };

// Isolate optional SQL, including lock contention or a deploy before migration.
// Never turn a successful save into a failed write or log a database payload.
async function optional<T>(c:Client, fn:()=>Promise<T>) {
  await c.query("SAVEPOINT draft_check");
  try {
    const ready = await c.query("SELECT to_regclass('public.bot_draft_checks') IS NOT NULL AS ready");
    if (!ready.rows[0]?.ready) return;
    return await fn();
  } catch {
    await c.query("ROLLBACK TO SAVEPOINT draft_check");
  } finally {
    await c.query("RELEASE SAVEPOINT draft_check");
  }
}

export async function recordCheck(c:Client, request:string, receipts?:Receipt[]) {
  return recordChecks(c,[{request,receipts:receipts??[]}],receipts?"collecting":"pending");
}

export async function recordChecks(c:Client, rows:{request:string; receipts:Receipt[]}[], state:"pending"|"collecting") {
  if (!rows.length) return;
  return optional(c,async()=>{
    const previous = (await c.query("SHOW lock_timeout")).rows[0].lock_timeout;
    await c.query("SET LOCAL lock_timeout='75ms'");
    const saved = await c.query(`INSERT INTO bot_draft_checks AS q(request_id,subject,connection_id,state,receipts,recorded_count)
      SELECT request,current_setting('renote.bot_subject')::uuid,current_setting('renote.bot_connection_id')::uuid,$2,x.receipts,jsonb_array_length(x.receipts)
      FROM jsonb_to_recordset($1::jsonb) x(request uuid,receipts jsonb)
      JOIN bot_draft_deliveries counts ON counts.request_id=x.request
      LEFT JOIN bot_draft_checks old ON old.request_id=x.request
      WHERE $2='collecting' OR counts.delivered_count=coalesce(old.recorded_count,0)
      ORDER BY request
      ON CONFLICT(request_id) DO UPDATE SET state=excluded.state,
      recorded_count=q.recorded_count+excluded.recorded_count,receipts=CASE
        WHEN q.receipts @> excluded.receipts THEN q.receipts
        WHEN jsonb_array_length(q.receipts || excluded.receipts)<=48 THEN q.receipts || excluded.receipts
        ELSE '[{"kind":"overflow"}]'::jsonb END
      WHERE q.state='collecting' RETURNING request_id`,[JSON.stringify(rows),state]);
    await c.query("SELECT set_config('lock_timeout',$1,true)",[previous]);
    return !!saved.rowCount;
  });
}

// Map only the exact selected (possibly clipped and non-contiguous) lines.
// JS indexes UTF-16; PostgreSQL substring uses one-based Unicode characters.
export function passageReceipt(hit:{body:string; version:string; start_pos:number; previous?:boolean},
  item:{id:string;kind:string;excerpt:string}):Receipt {
  let from = 0;
  const spans = [];
  for (const line of item.excerpt.split("\n")) {
    if (!line) continue;
    const at = hit.body.indexOf(line,from);
    if (at<0) return {kind:"invalid",id:item.id,version:hit.version,spans:[]};
    spans.push([hit.start_pos+Array.from(hit.body.slice(0,at)).length,Array.from(line).length]);
    from = at+line.length;
  }
  return {kind:item.kind,id:item.id,version:hit.version,previous:!!hit.previous,spans};
}

const version = (alias:string) => `${alias}.xmin::text||':'||to_char(${alias}.updated_at,'YYYY-MM-DD"T"HH24:MI:SS.US')||'Z'`;

// One boundary for dispatch, finalization and display. A receipt can narrow
// access only. It never grants access to a document by itself.
function authorized(input:boolean) {
  return `SELECT q.request_id AS id,q.items,q.state,r.user_id::text AS owner_id,
    CASE WHEN (to_jsonb(q)->>'usage_limited_on')::date=(statement_timestamp() AT TIME ZONE 'Asia/Tokyo')::date
      THEN to_jsonb(q)->>'usage_limited_on' END AS usage_day${input?`,r.instruction,d.excerpt AS body,parts.passages`:""}
    FROM bot_draft_checks q
    JOIN bot_draft_deliveries counts ON counts.request_id=q.request_id AND counts.delivered_count=q.recorded_count
    JOIN bot_requests r ON r.id=q.request_id AND r.supabase_subject=q.subject AND r.connection_id=q.connection_id
    JOIN users u ON u.id=r.user_id AND u.supabase_id=q.subject
    JOIN bot_connections c ON c.id=r.connection_id AND c.user_id=r.user_id AND c.supabase_subject=q.subject
    JOIN documents d ON d.id=r.result_id AND d.user_id=r.user_id
    LEFT JOIN tasks t ON t.id=r.source_task_id AND t.user_id=r.user_id
    LEFT JOIN documents s ON s.id=r.source_document_id AND s.user_id=r.user_id
    LEFT JOIN bot_style_settings b ON b.user_id=r.user_id
    CROSS JOIN LATERAL (
      SELECT count(*) AS total${input?`,
        jsonb_agg(jsonb_build_object('kind',p.kind,'previous',p.previous,'excerpt',(
          SELECT string_agg(substr(CASE WHEN p.kind='memo' THEN m.memo_text
            WHEN p.kind='task' THEN concat_ws(E'\\n',t.objective,t.description)
            ELSE doc.excerpt END,(span->>0)::int,(span->>1)::int),E'\\n' ORDER BY n)
          FROM jsonb_array_elements(p.spans) WITH ORDINALITY pieces(span,n)
        ))) AS passages`:""}
      FROM jsonb_to_recordset(q.receipts) AS p(kind text,id bigint,version text,previous boolean,spans jsonb)
      LEFT JOIN documents doc ON p.kind IN ('document','draft','style_note','link') AND doc.id=p.id AND doc.user_id=r.user_id
      LEFT JOIN memos m ON p.kind='memo' AND m.id=p.id AND m.user_id=r.user_id
      WHERE (p.kind='link' OR 'context:read'=ANY(c.scopes)) AND (
        (p.kind='task' AND p.id=t.id AND t.xmin::text=p.version)
        OR (m.id IS NOT NULL AND m.xmin::text=p.version AND NOT m.protection_enabled
          AND (m.project_id=r.project_id OR (m.project_id IS NULL AND r.project_id IS NULL AND m.id=t.source_memo_id)))
        OR (doc.id IS NOT NULL AND doc.xmin::text=p.version AND public.context_document_visible(r.user_id,doc.id)
          AND (doc.project_id IS NULL OR EXISTS(SELECT FROM projects pr WHERE pr.id=doc.project_id AND pr.user_id=r.user_id))
          AND (doc.project_id=r.project_id OR doc.id=ANY(r.reference_document_ids)
            OR (doc.project_id IS NULL AND r.project_id IS NULL AND (doc.id=s.id OR doc.source_task_id=t.id
              OR EXISTS(SELECT FROM bot_requests old WHERE old.user_id=r.user_id AND old.result_id=doc.id
                AND (old.id=r.reply_to_request_id OR (old.source_task_id=t.id AND old.result_version=${version("doc")}))))))
          AND (p.kind='link' OR (p.kind='style_note')=(doc.id IS NOT DISTINCT FROM b.style_document_id)))
      )
    ) parts
    WHERE q.request_id=ANY($1::uuid[]) AND parts.total=jsonb_array_length(q.receipts)
      AND q.state IN ('pending','done','failed') AND r.state='completed' AND r.operation='create_document_draft'
      AND r.result_version=${version("d")} AND d.publication_status='draft'
      AND d.source_task_id IS NOT DISTINCT FROM r.source_task_id AND d.project_id IS NOT DISTINCT FROM r.project_id
      AND public.context_document_visible(r.user_id,d.id)
      AND ((t.id IS NOT NULL AND t.project_id IS NOT DISTINCT FROM r.project_id AND public.context_task_visible(r.user_id,t.id)
        AND r.source_version=${version("t")}) OR (s.id IS NOT NULL AND s.project_id IS NOT DISTINCT FROM r.project_id
        AND public.context_source_document_visible(r.user_id,s.id) AND r.source_version=${version("s")}))
      AND (r.project_id IS NULL OR EXISTS(SELECT FROM projects pr WHERE pr.id=r.project_id AND pr.user_id=r.user_id))
      AND c.revoked_at IS NULL AND c.expires_at>clock_timestamp()
      AND c.scopes @> ARRAY['bot_requests:read','documents:draft:create']::text[]
      AND (r.assignee_slot IS NULL OR EXISTS(SELECT FROM bot_assignee_routes a
        WHERE a.user_id=r.user_id AND a.slot=r.assignee_slot AND a.connection_id=c.id))
      AND NOT EXISTS(SELECT FROM withdrawn_users w WHERE w.supabase_id=q.subject)
      AND NOT EXISTS(SELECT FROM withdrawal_storage_cleanups w WHERE w.supabase_id=q.subject)`;
}

export async function attachChecks(c:Client, rows:{id:string;result_id?:string|null;draft_check?:DraftCheck}[]) {
  const ids = rows.filter(row=>row.result_id).map(row=>row.id);
  if (!ids.length) return;
  const checks = await optional(c,()=>c.query(authorized(false),[ids]));
  for (const {id,state,items,usage_day} of checks?.rows??[]) {
    const row = rows.find(r=>r.id===id);
    // A temporary provider outage must not hide completed rule checks.
    if (row) row.draft_check = {state:Object.keys(items).length?"done":state,items,...(usage_day?{usage_limited:true,usage_day}:{})};
  }
}

async function transaction<T>(c:Client, fn:()=>Promise<T>) {
  await c.query("BEGIN");
  try {
    await c.query("SET LOCAL renote.draft_check_worker='on'; SET LOCAL statement_timeout='3s'; SET LOCAL lock_timeout='1s'");
    const value = await fn();
    await c.query("COMMIT");
    return value;
  } catch (error) {
    await c.query("ROLLBACK");
    throw error;
  }
}

export async function processDraftCheck(c:Client, env:Env) {
  if (env.BOT_DRAFT_CHECKS_ENABLED!=="true") return false;
  const job = await transaction(c,async()=>{
    const claimed = await c.query(`WITH ready AS (
      SELECT request_id FROM bot_draft_checks WHERE state='pending' AND next_at<=clock_timestamp()
        ORDER BY next_at,request_id LIMIT 1 FOR UPDATE SKIP LOCKED
      ) UPDATE bot_draft_checks q SET lease=gen_random_uuid(),next_at=clock_timestamp()+interval '1 minute',
        attempts=least(3,attempts+1),state=CASE WHEN attempts=3 THEN 'failed' ELSE 'pending' END
      FROM ready WHERE ready.request_id=q.request_id
      RETURNING q.request_id,q.lease,q.attempts,q.state,q.subject,q.connection_id`);
    return claimed.rows[0];
  });
  if (!job) return false;
  if (job.state==="failed") return true;
  const actor = ()=>c.query(`SELECT set_config('renote.bot_subject',$1,true),
    set_config('renote.bot_request_actor','bot',true),set_config('renote.bot_connection_id',$2,true)`,[job.subject,job.connection_id]);
  const args = [[job.request_id],job.lease];
  let meter:Meter|undefined;
  const data = await transaction(c,async()=>{
    await actor();
    const row = (await c.query(authorized(true)+" AND q.lease=$2",args)).rows[0];
    if (!row || env.AI_USAGE_ENABLED!=="true") return row;
    const slot=await reserveChecked(c,()=>reserveUsage(c,env,row.owner_id,"quality",
      bytes(row.instruction)+bytes(row.body)+bytes(JSON.stringify(row.passages)),{related:true}),
      async()=>!!(await c.query(authorized(false)+" AND q.lease=$2",args)).rowCount);
    if(slot===null) return;
    meter=slot;
    return row;
  });
  const input:DraftInput = {instruction:data?.instruction??"",body:data?.body??"",style:[],sources:[]};
  let remaining = 6000;
  for (const part of data?.passages??[]) {
    if (!part.excerpt || remaining<=0) continue;
    const excerpt = Array.from<string>(part.excerpt).slice(0,remaining).join("");
    remaining -= Array.from(excerpt).length;
    if (part.previous) input.previous = excerpt;
    if (part.kind==="style_note") input.style.push(excerpt);
    else input.sources.push(excerpt);
  }
  const ai = !skipInference(meter) && contextPacksEnabled(env) && mcpBotRequestsEnabled(env)
    && (!input.style.length || env.MCP_STYLE_NOTE_ENABLED==="true") && env.DRAFT_CHECK_MODEL && env.AI;
  const items = data ? await assessDraft(input,ai?env:{}) : {};
  const retry = ai && input.body.length<=8000 && job.attempts<3 &&
    (items.sources==="unchecked" || items.style==="unchecked");
  await transaction(c,async()=>{
    await actor();
    const valid = data && (await c.query(authorized(false)+" AND q.lease=$2",args)).rowCount;
    if (valid && meter) {
      await finishUsage(c,env,meter,bytes(JSON.stringify(items)));
      if (meter.limited) await optional(c,()=>c.query(`UPDATE bot_draft_checks SET usage_limited_on=$3::date
        WHERE request_id=ANY($1::uuid[]) AND lease=$2`,[...args,meter?.day]));
    }
    await c.query(`UPDATE bot_draft_checks SET state=$3,items=$4,lease=NULL,
      next_at=clock_timestamp()+interval '1 minute'
      WHERE request_id=ANY($1::uuid[]) AND lease=$2 AND state='pending'`,
      [...args,!valid?"discarded":retry?"pending":"done",JSON.stringify(valid?items:{})]);
  });
  return true;
}

export function scheduleDraftChecks(env:Env, ctx:{waitUntil(promise:Promise<unknown>):void}) {
  if (env.BOT_DRAFT_CHECKS_ENABLED!=="true") return;
  ctx.waitUntil(withBotManagementDb(env,async c=>{
    const until = Date.now()+20_000;
    for (let i=0;i<8 && Date.now()<until;i++) if (!await processDraftCheck(c,env)) break;
  }).catch(()=>{console.error({event:"draft_check.failed"});}));
}
