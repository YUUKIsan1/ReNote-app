import { bytes, cancelPackUsage, reserveUsage, reserveChecked, skipInference, finishUsage, limitNotice, type Meter } from "./ai-usage.ts";
import { passageReceipt, recordCheck } from "./draft-quality.ts";
import { splitOvernightInstruction } from "../../shared/bot-overnight.ts";
import { inspectReferenceLines, stripReferenceLines } from "../../shared/bot-references.ts";
import type { PoolClient } from "pg";
import { z } from "zod";
import { enabled, findSimilar, type ContextBindings } from "./context-embeddings.ts";
import { AuthenticationError } from "./auth.ts";
import { BotRequestError, browser, recordDeliveredSources } from "./bot-requests.ts";
import { documentSearchBody, memoSearchBody, searchPattern } from "./search.ts";
import type { ConnectedBotSession } from "./bot-connections.ts";
import type { AuthenticatedSession } from "./types.ts";

type Client = Pick<PoolClient, "query">;
const id = z.string().regex(/^[1-9]\d{0,18}$/).refine(v => /^[1-9]\d{0,18}$/.test(v) && BigInt(v) <= 9223372036854775807n);
export const contextPackSchema = z.strictObject({
  bot_request_id: z.uuid().optional(),
  scope: z.strictObject({ task_id: id, project_id: id.optional() }).optional(),
  query: z.string().trim().min(1).max(100).refine(s => !s.includes("\0")).optional(),
  include_style: z.boolean().default(true),
  max_chars: z.number().int().min(1).max(6000).default(6000),
  limit: z.number().int().min(1).max(12).default(10),
}).refine(v => v.bot_request_id ? !v.scope && !v.query : !!v.scope);
type Input = z.infer<typeof contextPackSchema>;

type Hit = {
  kind: "task" | "document" | "memo" | "draft" | "style_note";
  id: string; updated_at: string; title: string; body: string;
  previous?: boolean; clipped?: boolean; reason: string;
};

function wordsFor(text: string): string[] {
  // Keep Japanese compounds even when there are no spaces around particles.
  const parts = stripReferenceLines(text).match(/[\p{Script=Han}々]+|[\p{Script=Katakana}ー]+|[\p{Script=Hiragana}]{3,}|[\p{Script=Latin}\p{N}%_\\]+/gu) ?? [];
  return parts.filter(s => s.length <= 100 && !/^(ください|してください|について|します)$/.test(s));
}

function termsFor(title: string, instruction: string, mode: string | null): string[] {
  // A redo can quote an overnight template even when its own deadline mode changed.
  const parts = mode === "overnight" || instruction.startsWith("やり直し：") ? splitOvernightInstruction(instruction) : null;
  const prompt = parts?.corrections ?? instruction;
  const note = parts?.note ?? "";
  const groups = [prompt.replace(/^やり直し：/gm, ""), note, title].map(wordsFor);
  // Reserve a term per source so a long correction cannot displace the note or title.
  const first = groups.flatMap(words => words.slice(0, 1));
  return [...new Set([...first, ...groups.flat()])].slice(0, 8);
}

function excerptFor(hit: Hit, terms: string[]) {
  const paragraphs = hit.body.split(/\r?\n+/).map(s => s.trim()).filter(Boolean);
  const relevant = paragraphs.filter(s => terms.some(term => s.toLowerCase().includes(term.toLowerCase())));
  if (relevant.length) return relevant.join("\n");
  // A direct source, prior draft, or explicitly attached reference can be relevant by relation alone.
  if (hit.reason === "文字の一致") return "";
  return hit.kind === "task" ? paragraphs.join("\n") : paragraphs[0] ?? "";
}

export function buildContextPack(rows: Hit[], terms: string[], input: Input) {
  const items = [];
  let previous_draft = null;
  let used = 0, truncated = false;
  for (const hit of rows) {
    if (items.length + Number(!!previous_draft) >= input.limit || used >= input.max_chars) {
      truncated = true;
      break;
    }
    const title = [...hit.title].slice(0, Math.min(200, input.max_chars - used));
    used += title.length;
    const text = excerptFor(hit, terms);
    const excerpt = [...text].slice(0, Math.min(1000, input.max_chars - used));
    used += excerpt.length;
    const titleText = title.join(""), excerptText = excerpt.join("");
    const item = {
      kind: hit.kind, id: hit.id, title: titleText, updated_at: hit.updated_at,
      reason: hit.reason, excerpt: excerptText,
      truncated: !!hit.clipped || titleText !== hit.title || excerptText !== text,
    };
    truncated ||= item.truncated;
    if (hit.previous) previous_draft = item;
    else items.push(item);
  }
  return { pack_version: 1, items, previous_draft, truncated,
    budget: { max_chars: input.max_chars, used_chars: used, limit: input.limit } };
}

// Re-evaluate the complete boundary in the same snapshot as the excerpts.
// Caller IDs can narrow a task lookup, never extend a stored request.
const anchor = `
  SELECT coalesce(t.xmin,d.xmin)::text AS source_version, r.xmin::text AS request_version,
    r.id AS request_id, r.operation, r.instruction, r.request_mode, r.reference_document_ids,
    t.id AS task_id, t.source_memo_id, d.id AS document_id, coalesce(t.title,d.title) AS title,
    coalesce(t.project_id,d.project_id) AS project_id, parent.result_id AS previous_id
  FROM (SELECT $1::bigint AS owner_id) actor
  LEFT JOIN bot_requests r ON r.id=$2::uuid AND r.user_id=actor.owner_id AND r.supabase_subject=$3::uuid
    AND ($4::uuid IS NULL OR r.connection_id=$4::uuid)
    AND r.state='pending' AND r.expires_at>clock_timestamp()
    AND (r.assignee_slot IS NULL OR EXISTS (SELECT 1 FROM bot_assignee_routes route
      WHERE route.user_id=r.user_id AND route.slot=r.assignee_slot AND route.connection_id=r.connection_id))
  LEFT JOIN tasks t ON t.id=coalesce(r.source_task_id,$5::bigint) AND t.user_id=actor.owner_id
    AND NOT t.source_memo_text_redacted AND (t.source_memo_id IS NULL OR EXISTS (
      SELECT 1 FROM memos origin WHERE origin.id=t.source_memo_id AND origin.user_id=t.user_id AND NOT origin.protection_enabled))
  LEFT JOIN documents d ON d.id=r.source_document_id AND d.user_id=actor.owner_id
    AND NOT d.protection_enabled AND d.closed_at IS NULL AND d.content_format='page'
  LEFT JOIN bot_requests parent ON parent.id=r.reply_to_request_id AND parent.user_id=r.user_id
    AND parent.supabase_subject=r.supabase_subject AND parent.connection_id=r.connection_id
    AND parent.operation='create_document_draft' AND parent.state='completed'
    AND parent.source_task_id IS NOT DISTINCT FROM r.source_task_id
    AND parent.source_document_id IS NOT DISTINCT FROM r.source_document_id
    AND parent.project_id IS NOT DISTINCT FROM r.project_id
  WHERE (t.id IS NOT NULL OR d.id IS NOT NULL)
    AND EXISTS(SELECT 1 FROM users u WHERE u.id=actor.owner_id AND u.supabase_id=$3::uuid
      AND NOT EXISTS(SELECT 1 FROM withdrawn_users w WHERE w.supabase_id=u.supabase_id)
      AND NOT EXISTS(SELECT 1 FROM withdrawal_storage_cleanups w WHERE w.supabase_id=u.supabase_id))
    AND (coalesce($4::uuid,r.connection_id) IS NULL OR EXISTS(
      SELECT 1 FROM bot_connections c WHERE c.id=coalesce($4::uuid,r.connection_id)
        AND c.user_id=actor.owner_id AND c.supabase_subject=$3::uuid
        AND c.revoked_at IS NULL AND c.expires_at>clock_timestamp()
        AND ($4::uuid IS NULL OR 'context:read'=ANY(c.scopes))
        AND ($2::uuid IS NULL OR 'bot_requests:read'=ANY(c.scopes))))
    AND ($2::uuid IS NULL OR (r.id IS NOT NULL AND r.project_id IS NOT DISTINCT FROM coalesce(t.project_id,d.project_id)))
    AND ($6::bigint IS NULL OR t.project_id=$6::bigint)
    AND (coalesce(t.project_id,d.project_id) IS NULL OR EXISTS (
      SELECT 1 FROM projects p WHERE p.id=coalesce(t.project_id,d.project_id) AND p.user_id=actor.owner_id))`;

// A pre-link draft is eligible only at the exact version written by the request.
// Unlinking updates the row even if the user has not edited the text yet.
const linkedDraft = `(d.source_task_id=a.task_id OR (d.source_task_id IS NULL AND EXISTS (
  SELECT 1 FROM bot_requests old WHERE old.user_id=d.user_id AND old.source_task_id=a.task_id
    AND old.project_id IS NOT DISTINCT FROM a.project_id AND old.operation='create_document_draft'
    AND old.state='completed' AND old.result_id=d.id
    AND old.result_version=d.xmin::text||':'||to_char(d.updated_at,'YYYY-MM-DD"T"HH24:MI:SS.US')||'Z')))`;

// Equality intentionally does not group every unassigned record into a single space.
const materials = (installed: boolean) => `
  SELECT 'task' AS kind, t.id, t.updated_at, t.title, concat_ws(E'\\n', t.objective, t.description) AS body,
    false AS previous, 1 AS priority, '対象のタスク' AS reason, t.xmin::text AS version
  FROM tasks t WHERE t.user_id=$1 AND t.id=a.task_id
  UNION ALL
  SELECT CASE WHEN style THEN 'style_note' WHEN previous OR (linked AND publication_status='draft') THEN 'draft' ELSE 'document' END,
    id, updated_at, title, body, previous,
    CASE WHEN previous THEN 0 WHEN source THEN 1 WHEN attached THEN 2 WHEN style THEN 3 WHEN linked THEN 4 ELSE 5 END,
    CASE WHEN previous THEN '前回の下書き' WHEN source THEN '依頼の対象' WHEN attached THEN '添付資料'
      WHEN style THEN 'スタイルノート' WHEN linked THEN '同じタスク' ELSE '文字の一致' END, version
  FROM (
    SELECT d.id,d.xmin::text AS version,d.updated_at,d.title,d.publication_status,${documentSearchBody("d.")} AS body,
      d.id=a.document_id AS source, rel.linked,
      d.id=ANY(a.reference_document_ids) AS attached,
      d.id=a.previous_id AND d.project_id IS NOT DISTINCT FROM a.project_id
        AND (a.task_id IS NULL OR rel.linked) AS previous,
      d.id=s.style_document_id AS style
    FROM documents d LEFT JOIN bot_style_settings s ON s.user_id=d.user_id
    CROSS JOIN LATERAL (SELECT ${linkedDraft} AS linked) rel
    WHERE d.user_id=$1 AND d.closed_at IS NULL AND NOT d.protection_enabled AND d.content_format='page'
      AND (d.project_id IS NULL OR EXISTS (SELECT 1 FROM projects p WHERE p.id=d.project_id AND p.user_id=$1))
      AND (d.project_id=a.project_id OR d.id=ANY(a.reference_document_ids)
        OR (d.project_id IS NULL AND a.project_id IS NULL AND
          (d.id=a.document_id OR rel.linked OR (a.task_id IS NULL AND d.id=a.previous_id))))
      AND ($7::boolean OR d.id IS DISTINCT FROM s.style_document_id)
      ${installed ? "AND public.context_document_visible(d.user_id,d.id)" : ""}
  ) pages
  UNION ALL
  SELECT 'memo',m.id,m.updated_at,NULL::text,${memoSearchBody},false,
    CASE WHEN m.id=a.source_memo_id THEN 4 ELSE 5 END,
    CASE WHEN m.id=a.source_memo_id THEN 'タスクの元メモ' ELSE '文字の一致' END,m.xmin::text
  FROM memos m WHERE m.user_id=$1 AND NOT m.protection_enabled
    AND (m.project_id=a.project_id OR (m.project_id IS NULL AND a.project_id IS NULL AND m.id=a.source_memo_id))`;

// Turn only known, completed revision IDs into candidates. Scores never override
// Phase 1's source, space, attachment and style boundaries.
function search(installed: boolean, hybrid: boolean) {
  const matches = hybrid ? `
    SELECT j.kind,j.source_id,j.source_version,m.score,j.spans[2*m.part+1] AS part_start,
      j.spans[2*m.part+2] AS part_length
    FROM jsonb_to_recordset($13::jsonb) AS m(revision uuid,part int,score float8)
    JOIN context_index_jobs j ON j.revision=m.revision AND j.owner_id=$1 AND j.action='index'
      AND j.state='ready' AND m.part>=0 AND m.part<j.position` : `
    SELECT NULL::text AS kind,NULL::bigint AS source_id,NULL::text AS source_version,
      NULL::float8 AS score,NULL::int AS part_start,NULL::int AS part_length WHERE false`;
  return `WITH a AS (${anchor}), matches AS (${matches})
    SELECT a.task_id::text,a.project_id::text,a.request_id::text,a.operation,hit.*
    FROM a LEFT JOIN LATERAL (
      SELECT ranked.kind,ranked.id::text,left(coalesce(ranked.title,'メモ'),201) AS title,
        to_char(ranked.updated_at,'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_at,
        ranked.version, CASE WHEN part_start>0 THEN part_start ELSE greatest(1,pos-400) END AS start_pos,
        ranked.previous,CASE WHEN priority=5 AND score IS NOT NULL THEN '意味の近さ' ELSE reason END AS reason,
        CASE WHEN priority=5 AND part_start=0 AND NOT (body ILIKE ANY($8::text[])) THEN ''
          WHEN part_start>0 THEN substr(body,part_start,part_length)
          ELSE substr(body,greatest(1,pos-400),1600) END AS body,
        CASE WHEN part_start>0 THEN part_length=640 AND part_start+part_length<=length(body)
          ELSE pos>401 OR length(body)>1600 END AS clipped
      FROM (
        SELECT candidates.*,m.score,m.part_start,m.part_length,
          coalesce(m.score,0) + CASE WHEN title ILIKE ANY($8::text[]) THEN 0.35
            WHEN m.score IS NOT NULL AND body ILIKE ANY($8::text[]) THEN 0.15 ELSE 0 END AS match_rank
        FROM (${materials(installed)}) candidates
        LEFT JOIN matches m ON m.source_id=candidates.id AND m.source_version=candidates.version
          AND m.kind=CASE WHEN candidates.kind IN ('draft','style_note') THEN 'document' ELSE candidates.kind END
        WHERE priority<5 OR score IS NOT NULL OR title ILIKE ANY($8::text[]) OR body ILIKE ANY($8::text[])
        ORDER BY priority,match_rank DESC,updated_at DESC,id DESC,candidates.kind LIMIT $9
      ) ranked
      CROSS JOIN LATERAL (SELECT coalesce(min(nullif(strpos(lower(ranked.body),lower(term)),0)),1) AS pos
        FROM unnest($10::text[]) term) location
      ORDER BY priority,match_rank DESC,ranked.updated_at DESC,ranked.id DESC,kind
    ) hit ON true
    WHERE a.source_version=$11 AND a.request_version IS NOT DISTINCT FROM $12::text
      ${installed ? "AND (a.document_id IS NULL OR public.context_document_visible($1,a.document_id)) AND (a.task_id IS NULL OR public.context_task_visible($1,a.task_id))" : ""}`;
}

async function preparePack(client: Client, owner: string, subject: string, connection: string | null, input: Input,
  style: boolean, env: ContextBindings, expiresAt?: number, signal?: AbortSignal) {
  const args = [owner, input.bot_request_id ?? null, subject, connection, input.scope?.task_id ?? null, input.scope?.project_id ?? null];
  const first = await client.query(`SELECT left(title,200) AS title,instruction,request_mode,document_id::text,task_id::text,source_version,request_version,
    to_regprocedure('public.context_document_visible(bigint,bigint)') IS NOT NULL AS installed
    FROM (${anchor}) source`, args);
  const source = first.rows[0];
  if (!source || (expiresAt !== undefined && expiresAt*1000 <= Date.now()) || inspectReferenceLines(source.instruction ?? "").needsEdit) throw new BotRequestError("target_unavailable");
  const installed = source.installed === true;
  if (installed) {
    const ok = await client.query(`SELECT ($2::bigint IS NULL OR public.context_document_visible($1,$2))
      AND ($3::bigint IS NULL OR public.context_task_visible($1,$3)) AS safe`, [owner,source.document_id,source.task_id]);
    if (!ok.rows[0]?.safe) throw new BotRequestError("target_unavailable");
  }
  const terms = input.query ? [input.query] : termsFor(source.title, source.instruction ?? "", source.request_mode);
  const query=input.query ?? terms.join(" ");
  const semantic = !!(installed && enabled(env) && query.trim());
  let packUsage:Meter|undefined;
  let embedUsage:Meter|undefined;
  if (env.AI_USAGE_ENABLED==="true") {
    const slot=await reserveChecked(client,async()=>{
      packUsage=await reserveUsage(client,env,owner,"context",bytes(query),{related:!!input.bot_request_id});
      if (semantic && !skipInference(packUsage))
        return reserveUsage(client,env,owner,"embedding",bytes(Array.from(query).slice(0,640).join("")));
    },async()=>{
      const valid=await client.query(`SELECT FROM (${anchor}) a WHERE a.source_version=$7
        AND a.request_version IS NOT DISTINCT FROM $8::text
        ${installed ? "AND (a.document_id IS NULL OR public.context_document_visible($1,a.document_id)) AND (a.task_id IS NULL OR public.context_task_visible($1,a.task_id))" : ""}`,
        [...args,source.source_version,source.request_version]);
      return !signal?.aborted && !!valid.rowCount && (expiresAt===undefined || expiresAt*1000>Date.now());
    });
    if (slot===null) throw new BotRequestError("target_unavailable");
    embedUsage=slot;
  }
  return {owner,connection,input,style,env,expiresAt,args,source,installed,terms,query,packUsage,embedUsage,
    dispatch:semantic && !skipInference(packUsage) && !skipInference(embedUsage)};
}

type Plan=Awaited<ReturnType<typeof preparePack>>;

async function matchPack({dispatch,env,owner,query}:Plan) {
  let vectorBytes=0;
  const matches=dispatch ? await findSimilar(env,owner,query,size=>{vectorBytes=size;}) : [];
  return {matches,vectorBytes};
}

async function deliverPack(client:Client,plan:Plan,{matches,vectorBytes}:Awaited<ReturnType<typeof matchPack>>) {
  const {owner,connection,input,style,env,expiresAt,args,source,installed,terms,packUsage,embedUsage}=plan;
  if (embedUsage) await finishUsage(client,env,embedUsage,vectorBytes);
  const params = [...args, style && input.include_style, terms.map(searchPattern), input.limit + 1, terms,
    source.source_version, source.request_version];
  const { rows } = await client.query(search(installed,matches.length>0),matches.length ? [...params,JSON.stringify(matches)] : params);
  const current = rows[0];
  if (!current || (expiresAt !== undefined && expiresAt*1000 <= Date.now())) throw new BotRequestError("target_unavailable");
  const pack = buildContextPack(rows.filter(r => r.id), terms, input);
  if (installed && current.request_id && current.operation === "create_document_draft") {
    // Record only what survived both budgets. Both callers hold the account
    // transaction until this receipt commits, so a failed receipt yields no pack.
    const sources = [...pack.items, ...(pack.previous_draft ? [pack.previous_draft] : [])];
    await recordDeliveredSources(client,owner,sources.map(s=>({
      requestId:current.request_id, id:s.id,
      kind:s.kind==="draft" || s.kind==="style_note" ? "document" : s.kind,
    })));
    if (connection && env.BOT_DRAFT_CHECKS_ENABLED==="true") {
      await recordCheck(client,current.request_id,sources.map(item=>passageReceipt(
        rows.find(hit=>hit.kind===item.kind && hit.id===item.id),item)));
    }
  }
  if(packUsage) await finishUsage(client,env,packUsage,bytes(JSON.stringify(pack)));
  return {
    ...limitNotice(skipInference(packUsage) ? packUsage : embedUsage),
    ...pack,
    request: current.request_id ? { id: current.request_id, operation: current.operation } : null,
    scope: { task_id: current.task_id, project_id: current.project_id },
  };
}

export async function queryBrowserContextPack(client: Client, session: AuthenticatedSession, input: Input, style: boolean, env: ContextBindings = {}) {
  const prepare=(owner:string)=>preparePack(client,owner,session.subject,null,contextPackSchema.parse(input),style,env);
  if (env.AI_USAGE_ENABLED!=="true" || !enabled(env)) return browser(client,session,false,async owner=>{
    const plan=await prepare(owner);
    return deliverPack(client,plan,await matchPack(plan));
  });
  // Commit the validated dispatch before calling the provider. A stale
  // result or a failed receipt cannot give back an already spent slot.
  const plan=await browser(client,session,false,prepare);
  const matches=await matchPack(plan);
  return browser(client,session,false,owner=>{
    if (owner!==plan.owner) throw new BotRequestError("target_unavailable");
    return deliverPack(client,plan,matches);
  });
}

export async function queryBotContextPack(client: Client, session: ConnectedBotSession, input: Input, style: boolean, env: ContextBindings = {}, signal?: AbortSignal) {
  if (session.kind !== "bot" || !session.connectionId || !session.scopes.includes("context:read")
    || (input.bot_request_id && !session.scopes.includes("bot_requests:read"))) throw new AuthenticationError("Unauthorized");
  const plan=await preparePack(client, session.userId, session.subject, session.connectionId, contextPackSchema.parse(input), style, env, session.expiresAt, signal);
  if (plan.dispatch && plan.embedUsage?.counter) {
    if (!session.dispatchEmbedding) throw new BotRequestError("target_unavailable");
    const matches = await session.dispatchEmbedding(() => matchPack(plan), signal,
      () => cancelPackUsage(client, plan.packUsage, plan.embedUsage));
    signal?.throwIfAborted();
    return deliverPack(client, plan, matches);
  }
  signal?.throwIfAborted();
  return deliverPack(client,plan,await matchPack(plan));
}
