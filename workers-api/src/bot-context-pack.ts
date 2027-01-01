import { splitOvernightInstruction } from "../../shared/bot-overnight.ts";
import { inspectReferenceLines, stripReferenceLines } from "../../shared/bot-references.ts";
import type { PoolClient } from "pg";
import { z } from "zod";
import { combineProbes, enabled, FRESH_BODY_CHARS, FRESH_PARTS, PART_CHARS, INDEX_BATCH_SIZE, TOP_K, semanticProbe,
  type ContextBindings, type FreshResult, type FreshSource, type SemanticLookup } from "./context-embeddings.ts";
import { AuthenticationError } from "./auth.ts";
import { measured, type ContextPackTiming } from "./bot-mcp-observation.ts";
import { BotRequestError, browser, recordDeliveredSources } from "./bot-requests.ts";
import { documentSearchBody, memoSearchBody, searchPattern } from "./search.ts";
import type { AuthenticatedSession, BotSession } from "./types.ts";

type Client = Pick<PoolClient, "query"> & {readonly pipeline?: boolean};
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
  const parts = text.match(/[\p{Script=Han}々]+|[\p{Script=Katakana}ー]+|[\p{Script=Hiragana}]{3,}|[\p{Script=Latin}\p{N}%_\\]+/gu) ?? [];
  return parts.filter(s => s.length <= 100 && !/^(ください|してください|について|します)$/.test(s));
}

function searchText(title: string, instruction: string, mode: string | null) {
  // A redo can quote an overnight template even when its own deadline mode changed.
  const parts = mode === "overnight" || instruction.startsWith("やり直し：") ? splitOvernightInstruction(instruction) : null;
  const prompt = parts?.corrections ?? instruction;
  const note = parts?.note ?? "";
  const text = [prompt.replace(/^やり直し：/gm, ""), note, title].map(s=>stripReferenceLines(s).trim());
  const groups = text.map(wordsFor);
  // Reserve a term per source so a long correction cannot displace the note or title.
  const first = groups.flatMap(words => words.slice(0, 1));
  const words = [...new Set([...first, ...groups.flat()])].slice(0, 8);
  // Keep particles, compounds and word order in the embedding. Reserve space
  // for the owner's note and title even after a long correction.
  const semantic = text.map((s,i)=>Array.from(s).slice(0,[350,160,128][i]).join("")).filter(Boolean).join("\n");
  return {words,semantic};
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

// During a rolling upgrade, older databases only know about visible requests.
const unacceptedDrafts = (versions: boolean) => versions
  ? "SELECT document_id,generated_version FROM public.context_unaccepted_drafts WHERE document_id=pages.id"
  : `SELECT old.result_id,old.result_version FROM bot_requests old
     WHERE old.user_id=$1 AND old.operation='create_document_draft' AND old.state='completed'
       AND old.owner_review IS DISTINCT FROM 'accepted'
       AND old.result_id IS NOT NULL AND old.result_version IS NOT NULL`;

// Equality intentionally does not group every unassigned record into a single space.
const materials = (installed: boolean, versions: boolean) => `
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
  -- Do not feed an unreviewed or superseded bot output back into an unrelated
  -- request. Exact version matching keeps user edits eligible. Direct links win.
  WHERE a.request_id IS NULL OR previous OR source OR attached OR style OR linked
    OR publication_status IS DISTINCT FROM 'draft'
    OR (pages.id,pages.version||':'||to_char(pages.updated_at,'YYYY-MM-DD"T"HH24:MI:SS.US')||'Z') NOT IN (
      ${unacceptedDrafts(versions)})
  UNION ALL
  SELECT 'memo',m.id,m.updated_at,NULL::text,${memoSearchBody},false,
    CASE WHEN m.id=a.source_memo_id THEN 4 ELSE 5 END,
    CASE WHEN m.id=a.source_memo_id THEN 'タスクの元メモ' ELSE '文字の一致' END,m.xmin::text
  FROM memos m WHERE m.user_id=$1 AND NOT m.protection_enabled
    AND (m.project_id=a.project_id OR (m.project_id IS NULL AND a.project_id IS NULL AND m.id=a.source_memo_id))`;

const FRESH_SOURCES = 4;
const nonLexical = `c.priority=5 AND NOT coalesce(c.title ILIKE ANY($8::text[]),false)
    AND NOT coalesce(c.body ILIKE ANY($8::text[]),false)`;

type ProjectSource = FreshSource & {position:number};
// Pending jobs have position zero. Bound the transfer before returning
// their bodies, reserving one slot for the query. Count Unicode code points
// per line like paragraphs(); uncommon whitespace can only overestimate.
const pendingParts = `CASE WHEN j.state='pending' THEN greatest(1,
  CASE WHEN coalesce(c.title,'')='' THEN 0 ELSE 1 END +
  (SELECT coalesce(sum((length(btrim(line,E' \\t\\r\\f　'))+${PART_CHARS-1})/${PART_CHARS}),0)
   FROM string_to_table(left(c.body,${FRESH_BODY_CHARS}),E'\\n') AS lines(line))
) ELSE 0 END`;

// Only for an explicit task/project query. Count every visible source before
// checking eligibility, including an overflow row and sources without jobs.
// A fixed source, lexical hit or non-empty task body can change the ranking.
const projectSources = `,
  CASE WHEN a.project_id IS NOT NULL AND length(a.title)<$9::int AND EXISTS (
    SELECT FROM tasks t WHERE t.user_id=$1 AND t.id=a.task_id
      AND coalesce(t.objective,'')='' AND coalesce(t.description,'')=''
  ) THEN (
    SELECT jsonb_agg(jsonb_build_object(
      'revision',j.revision,'state',j.state,'version',c.version,'position',j.position,
      'title',CASE WHEN j.state='pending' THEN left(c.title,${PART_CHARS}) END,
      'body',CASE WHEN j.state='pending' THEN left(coalesce(c.body,''),${FRESH_BODY_CHARS}) END,
      'clipped',false) ORDER BY c.updated_at DESC,j.revision)
    FROM (SELECT * FROM (${materials(true,false)}) m WHERE m.kind<>'task' LIMIT ${FRESH_SOURCES+1}) c
    LEFT JOIN context_index_jobs j ON j.owner_id=$1 AND j.action='index' AND j.kind=c.kind AND j.source_id=c.id
    HAVING count(*)<=${FRESH_SOURCES} AND count(DISTINCT j.state)=1 AND sum(j.position)<=${FRESH_PARTS}
      AND sum(${pendingParts})<${FRESH_PARTS}
      AND bool_and((${nonLexical} AND c.updated_at>(now() AT TIME ZONE 'UTC')-interval '3 minutes'
        AND ((j.state='pending' AND j.position=0 AND j.queued_at>now()-interval '3 minutes'
          AND (j.source_version IS NULL OR j.source_version=c.version) AND length(coalesce(c.body,''))<=${FRESH_BODY_CHARS})
          OR (j.state='ready' AND j.source_version=c.version AND j.position>0 AND j.next_at>now()-interval '3 minutes'))
      ) IS TRUE)
  ) END AS project_sources`;

// Re-read the exact waiting revisions under the current request/connection
// right before embedding. A new backfill job alone is not a recent edit.
function freshSources(versions: boolean) {
  return `SELECT j.revision,j.state,c.version,left(c.title,${PART_CHARS}) AS title,left(coalesce(c.body,''),${FRESH_BODY_CHARS}) AS body,
      length(coalesce(c.body,''))>${FRESH_BODY_CHARS} AS clipped
    FROM (${anchor}) a CROSS JOIN LATERAL (${materials(true,versions)}) c
    JOIN context_index_jobs j ON j.owner_id=$1 AND j.action='index' AND j.state IN ('pending','ready')
      AND j.kind=c.kind AND j.source_id=c.id AND j.revision=ANY($11::uuid[])
      AND (j.source_version=c.version OR (j.state='pending' AND j.source_version IS NULL))
    WHERE a.source_version=$9 AND a.request_version IS NOT DISTINCT FROM $10::text
      AND (a.document_id IS NULL OR public.context_document_visible($1,a.document_id))
      AND (a.task_id IS NULL OR public.context_task_visible($1,a.task_id))
      AND a.project_id IS NOT NULL AND ${nonLexical}
      AND c.updated_at>(now() AT TIME ZONE 'UTC')-interval '3 minutes'
    ORDER BY c.updated_at DESC,j.revision LIMIT ${FRESH_SOURCES}`;
}

// Scores never override the owner, project, attachment and style boundaries.
// Fresh offsets are generated inside this request for one exact row version.
function search(installed: boolean, hybrid: boolean, automatic: boolean, versions: boolean,
  mode: "prefetch" | "check_missing" | "normal") {
  const pending = mode==="prefetch";
  const matches = hybrid ? `
    SELECT DISTINCT ON (j.revision) j.revision,j.kind,j.source_id,coalesce(m.version,j.source_version) AS source_version,
      m.score,coalesce(m.part_start,j.spans[2*m.part+1]) AS part_start,
      coalesce(m.part_length,j.spans[2*m.part+2]) AS part_length
    FROM jsonb_to_recordset($13::jsonb) AS m(revision uuid,part int,score float8,version text,part_start int,part_length int)
    JOIN context_index_jobs j ON j.revision=m.revision AND j.owner_id=$1 AND j.action='index'
    WHERE (m.version IS NULL AND j.state='ready' AND m.part>=0 AND m.part<j.position)
      OR (m.version IS NOT NULL AND j.state IN ('pending','ready')
        AND (j.source_version=m.version OR (j.state='pending' AND j.source_version IS NULL)))
    ORDER BY j.revision,m.score DESC,m.part NULLS LAST` : `
    SELECT NULL::text AS kind,NULL::bigint AS source_id,NULL::text AS source_version,
      NULL::float8 AS score,NULL::int AS part_start,NULL::int AS part_length WHERE false`;
  const scored = `
    SELECT candidates.*,m.score,m.part_start,m.part_length,
      coalesce(m.score,0) + CASE WHEN title ILIKE ANY($8::text[]) THEN 0.35
        WHEN m.score IS NOT NULL AND body ILIKE ANY($8::text[]) THEN 0.15 ELSE 0 END AS match_rank
    FROM available candidates
    LEFT JOIN matches m ON m.source_id=candidates.id AND m.source_version=candidates.version
      AND m.kind=CASE WHEN candidates.kind IN ('draft','style_note') THEN 'document' ELSE candidates.kind END
    WHERE priority<5 OR score IS NOT NULL OR title ILIKE ANY($8::text[]) OR body ILIKE ANY($8::text[])`;
  // Only compare automatic suggestions after scope and version checks. A score
  // with no lexical bonus is semantic-only. Preserve strong matches and the
  // best paraphrase (including ties) even when every score is below 0.60.
  const eligible = hybrid && automatic ? `
    SELECT * FROM (
      SELECT scored.*,max(score) FILTER (WHERE priority=5 AND match_rank=score) OVER () AS best
      FROM (${scored}) scored
    ) suggestions
    WHERE priority<5 OR score IS NULL OR match_rank>score OR score>=0.60 OR score=best` : scored;
  // Only unresolved versions can trigger another wait. A completed direct
  // comparison stays valid if the same index job becomes ready meanwhile.
  const jobs = hybrid ? `, optional_jobs AS (
    SELECT j.state,j.revision,j.position,j.next_at,c.updated_at,c.version
      ${pending ? `, j.source_version,
        CASE WHEN j.state='pending' THEN left(c.title,${PART_CHARS}) END AS title,
        CASE WHEN j.state='pending' THEN left(coalesce(c.body,''),${FRESH_BODY_CHARS}) END AS body,
        CASE WHEN j.state='pending' THEN length(coalesce(c.body,''))>${FRESH_BODY_CHARS} END AS clipped` : ""}
    FROM available c JOIN context_index_jobs j
      ON j.owner_id=$1 AND j.kind=c.kind AND j.source_id=c.id AND j.action='index'
    WHERE ${nonLexical} AND (j.revision::text||':'||c.version)<>ALL($16::text[])
      AND ((j.state='pending' AND j.queued_at>now()-interval '3 minutes')
        OR (j.state='ready' AND j.source_version=c.version AND j.position>0
          AND ($15::boolean OR j.next_at>now()-interval '3 minutes')))
  ), waiting AS (
    SELECT * FROM optional_jobs j WHERE state='pending'
      OR (j.next_at>now()-interval '3 minutes' AND NOT EXISTS (
        SELECT FROM generate_series(
          ((j.position-1)/${INDEX_BATCH_SIZE})*${INDEX_BATCH_SIZE}, j.position-1
        ) AS final_batch(part)
        WHERE (j.revision::text||':'||final_batch.part)=ANY($14::text[])
      ))
  ), recent AS (
    SELECT * FROM waiting WHERE updated_at>(now() AT TIME ZONE 'UTC')-interval '3 minutes'
    ORDER BY updated_at DESC,revision LIMIT ${FRESH_SOURCES}
  )` : "";
  // Prefetch only when compareFirst can use these rows immediately. $9
  // includes a lookahead row. Before trimming excerpts, the selected text
  // bounds the final character count. If in doubt, defer to the normal read.
  const pendingSources = pending ? `
    CASE WHEN row_number() OVER ()=1
      AND count(*) OVER () < $9::bigint - 1
      AND max(hit.priority) OVER () < 5
      AND sum(length(hit.title) + length(coalesce(hit.body,''))) OVER () < $17::int
      AND NOT EXISTS (SELECT FROM optional_jobs WHERE state='ready')
      AND NOT EXISTS (
        SELECT FROM recent r JOIN unnest($14::text[]) seen(part)
          ON split_part(seen.part,':',1)=r.revision::text
      )
      THEN (SELECT jsonb_agg(to_jsonb(src) ORDER BY src.updated_at DESC,src.revision) FROM (
        SELECT revision,state,version,updated_at,title,body,clipped
        FROM recent WHERE state='pending' AND (source_version=version OR source_version IS NULL)
      ) src) END AS pending_sources,` : "";
  const progress = hybrid ? `
    EXISTS (SELECT FROM waiting WHERE state='pending') AS index_pending,
    ${mode==="check_missing" ? `EXISTS (SELECT FROM optional_jobs WHERE state='ready'
      AND (revision::text||':'||version)=ANY($17::text[])) AS missing_parts,` : ""}
    EXISTS (SELECT FROM waiting WHERE state='ready') AS refresh_suggested,
    ARRAY(SELECT revision::text||':'||version FROM recent ORDER BY updated_at DESC,revision) AS fresh_versions,
    ${pendingSources}
    ARRAY(
      SELECT j.revision::text||':'||(j.position-1-g.n)
      FROM (SELECT * FROM optional_jobs WHERE state='ready'
        ORDER BY updated_at DESC,revision LIMIT ${TOP_K}) j
      CROSS JOIN LATERAL generate_series(0,least(j.position,${TOP_K})-1) g(n)
      WHERE (j.revision::text||':'||(j.position-1-g.n))<>ALL($14::text[])
      ORDER BY g.n,j.updated_at DESC,j.revision LIMIT ${TOP_K}
    ) AS scoped_ids` : "false AS refresh_suggested";
  return `WITH a AS (${anchor}), matches AS (${matches}), available AS NOT MATERIALIZED (
      SELECT m.* FROM a CROSS JOIN LATERAL (${materials(installed, versions)}) m
    )${jobs}
    SELECT a.task_id::text,a.project_id::text,a.request_id::text,a.operation,hit.*,
      ${progress}
    FROM a LEFT JOIN LATERAL (
      SELECT ranked.priority,ranked.kind,ranked.id::text,left(coalesce(ranked.title,'メモ'),201) AS title,
        to_char(ranked.updated_at,'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_at,
        ranked.previous,CASE WHEN priority=5 AND score IS NOT NULL THEN '意味の近さ' ELSE reason END AS reason,
        CASE WHEN priority=5 AND part_start=0 AND NOT (body ILIKE ANY($8::text[])) THEN ''
          WHEN part_start>0 THEN substr(body,part_start,part_length)
          ELSE substr(body,greatest(1,pos-400),1600) END AS body,
        CASE WHEN part_start>0 THEN part_length=${PART_CHARS} AND part_start+part_length<=length(body)
          ELSE pos>401 OR length(body)>1600 END AS clipped
      FROM (
        ${eligible}
        ORDER BY priority,match_rank DESC,updated_at DESC,id DESC,kind LIMIT $9
      ) ranked
      CROSS JOIN LATERAL (SELECT coalesce(min(nullif(strpos(lower(ranked.body),lower(term)),0)),1) AS pos
        FROM unnest($10::text[]) term) location
      ORDER BY priority,match_rank DESC,ranked.updated_at DESC,ranked.id DESC,kind
    ) hit ON true
    WHERE a.source_version=$11 AND a.request_version IS NOT DISTINCT FROM $12::text
      ${installed ? "AND (a.document_id IS NULL OR public.context_document_visible($1,a.document_id)) AND (a.task_id IS NULL OR public.context_task_visible($1,a.task_id))" : ""}`;
}


type IndexCounts = {not_ready: number; failed: number; stale_revision: number; unindexed: number};
// Counts only. Sources follow the same visibility rules as indexing, and the
// project is the one already resolved for this pack. Nothing here is returned.
async function indexCounts(client: Client, owner: string, project: string): Promise<IndexCounts | null> {
  const { rows } = await client.query(`WITH src AS (
        SELECT 'task' AS kind, s.id, s.xmin::text AS version FROM tasks s
          WHERE s.user_id=$1 AND s.project_id=$2::bigint AND public.context_task_visible(s.user_id,s.id)
        UNION ALL
        SELECT 'document', s.id, s.xmin::text FROM documents s
          WHERE s.user_id=$1 AND s.project_id=$2::bigint AND public.context_document_visible(s.user_id,s.id)
        UNION ALL
        SELECT 'memo', s.id, s.xmin::text FROM memos s
          WHERE s.user_id=$1 AND s.project_id=$2::bigint AND NOT s.protection_enabled
      ), jobs AS (
        SELECT kind, source_id, state, source_version FROM context_index_jobs WHERE owner_id=$1 AND action='index'
      )
      SELECT count(*) FILTER (WHERE j.state='pending')::int AS not_ready,
        count(*) FILTER (WHERE j.state='failed')::int AS failed,
        count(*) FILTER (WHERE j.state='ready' AND j.source_version IS DISTINCT FROM src.version)::int AS stale_revision,
        count(*) FILTER (WHERE j.source_id IS NULL)::int AS unindexed
      FROM src LEFT JOIN jobs j ON j.kind=src.kind AND j.source_id=src.id`, [owner, project]);
  return rows[0] as IndexCounts;
}

type SearchLog = {
  project_comparison?: "batch" | "indexed";
  initial_status?: SemanticLookup["status"]; initial_vectorize_ms?: number | null;
  retry_status?: SemanticLookup["status"]; retry_vectorize_ms?: number | null;
  fresh_status?: FreshResult["status"] | "source_timeout"; fresh_matches?: number; fresh_ms?: number;
  scoped_requested?: number; scoped_found?: number; scoped_matches?: number;
  scoped_below_threshold?: number; scoped_rejected?: number;
  scoped_status?: SemanticLookup["status"]; scoped_ms?: number | null;
  refresh_suggested?: boolean; retry_reason?: "index_pending" | "index_propagating";
};

function logSemanticSearch(lookup: SemanticLookup, hits: {reason?: string}[],
  pack: ReturnType<typeof buildContextPack>, index: IndexCounts | null, diagnostics: SearchLog) {
  try {
    const delivered = [...pack.items, ...(pack.previous_draft ? [pack.previous_draft] : [])];
    console.info(JSON.stringify({
      event: "context_search",
      semantic_status: lookup.status,
      ...diagnostics,
      embedding_ms: lookup.embedding_ms,
      vectorize_ms: lookup.vectorize_ms,
      vector_rows: lookup.vector_rows,
      ...(lookup.saturated ? {global_top_k_full:true} : {}),
      matched_revisions: lookup.matched_revisions,
      semantic_candidates: hits.filter(h => h.reason === "意味の近さ").length,
      semantic_items: delivered.filter(i => i.reason === "意味の近さ").length,
      items: delivered.length,
      index_not_ready: index?.not_ready ?? null,
      index_failed: index?.failed ?? null,
      index_stale_revision: index?.stale_revision ?? null,
      index_unindexed: index?.unindexed ?? null,
    }));
  } catch { /* Diagnostics must not change the pack. */ }
}

async function readPack(client: Client, owner: string, subject: string, connection: string | null, input: Input,
  style: boolean, env: ContextBindings, expiresAt?: number, signal?: AbortSignal, hasVisibility = false, timing?: ContextPackTiming) {
  const args = [owner, input.bot_request_id ?? null, subject, connection, input.scope?.task_id ?? null, input.scope?.project_id ?? null];
  const projectArgs = connection && hasVisibility && input.scope?.project_id && input.query && input.limit>1 && enabled(env,owner)
    ? [style && input.include_style,[searchPattern(input.query)],input.max_chars] : null;
  const first = await measured(timing,"anchor",client.query(`SELECT left(title,200) AS title,instruction,request_mode,document_id::text,task_id::text,project_id::text,source_version,request_version,
    to_regclass('public.context_unaccepted_drafts') IS NOT NULL AS draft_versions,
    to_regprocedure('public.context_document_visible(bigint,bigint)') IS NOT NULL AS installed
    ${projectArgs ? projectSources : ""}
    FROM (${anchor}) a
    ${hasVisibility ? `WHERE (document_id IS NULL OR public.context_document_visible($1,document_id))
      AND (task_id IS NULL OR public.context_task_visible($1,task_id))` : ""}`, projectArgs ? [...args,...projectArgs] : args));
  const source = first.rows[0];
  if (!source || (expiresAt !== undefined && expiresAt*1000 <= Date.now()) || inspectReferenceLines(source.instruction ?? "").needsEdit) throw new BotRequestError("target_unavailable");
  const installed = source.installed === true;
  if (installed && !hasVisibility) {
    const ok = await measured(timing,"anchor",client.query(`SELECT ($2::bigint IS NULL OR public.context_document_visible($1,$2))
      AND ($3::bigint IS NULL OR public.context_task_visible($1,$3)) AS safe`, [owner,source.document_id,source.task_id]));
    if (!ok.rows[0]?.safe) throw new BotRequestError("target_unavailable");
  }
  const {words,semantic} = input.query ? {words:[input.query],semantic:input.query}
    : searchText(source.title, source.instruction ?? "", source.request_mode);
  // A particle boundary can leave a single kanji such as 送. Preserve the full
  // embedding query and explicit searches, but avoid incidental substring hits.
  const longer = words.filter(word => [...word].length > 1);
  const terms = input.bot_request_id && longer.length ? longer : words;
  function checkActive() {
    signal?.throwIfAborted();
    if (expiresAt !== undefined && expiresAt*1000 <= Date.now()) throw new BotRequestError("target_unavailable");
  }
  const filters = [...args, style && input.include_style, terms.map(searchPattern)];
  const params = [...filters, input.limit + 1, terms, source.source_version, source.request_version];
  const project: ProjectSource[] = source.project_sources ?? [];
  const readyParts = project[0]?.state==="ready" ? project.map(({revision,version,position})=>({
    key:revision+":"+version, ids:Array.from({length:position},(_,i)=>revision+":"+i),
  })) : undefined;
  const readyIds = readyParts?.flatMap(source=>source.ids);
  const select = async (result: SemanticLookup, fresh?: FreshResult, firstPass = false) => {
    // A failed index read may still leave a usable request-local embedding.
    const hybrid = ["ok","no_hits","vectorize_timeout","vectorize_error"].includes(result.status);
    const prefetch = firstPass && !!connection && !!input.scope && !!source.project_id
      && input.limit > 1 && (result.status==="ok" || result.status==="no_hits");
    // A final-batch hit alone does not cover a known missing part. Recheck
    // these exact versions against visible, unfinished jobs after each probe.
    const missing = readyParts?.filter(({key,ids})=>!fresh?.complete.includes(key) && ids.some(id=>!result.seen?.includes(id)))
      .map(source=>source.key) ?? [];
    const mode = prefetch ? "prefetch" : missing.length ? "check_missing" : "normal";
    const sql = search(installed,hybrid,!!input.bot_request_id,source.draft_versions === true,mode);
    const {rows} = await measured(timing,"rank",client.query(sql,hybrid ? [...params,
      JSON.stringify([...result.matches,...(fresh?.matches ?? [])]),result.seen ?? [],!!result.saturated,fresh?.complete ?? [],
      ...(mode==="prefetch" ? [input.max_chars] : mode==="check_missing" ? [missing] : [])] : params));
    checkActive();
    const current = rows[0];
    if (!current) throw new BotRequestError("target_unavailable");
    const pack = buildContextPack(rows.filter(r=>r.id),terms,input);
    // Optional hits can be displaced by a stronger new match. Only a budget
    // exhausted by fixed items (task, attachments, etc.) rules out a refresh.
    const used = pack.items.length + Number(!!pack.previous_draft);
    const room = (
      (used < input.limit && pack.budget.used_chars < input.max_chars) ||
      rows.slice(0,used).some(r=>r.priority===5));
    const refresh = room && (current.index_pending === true || current.refresh_suggested === true || current.missing_parts === true);
    const scopedIds: string[] = room && current.project_id && (result.saturated || current.refresh_suggested)
      ? current.scoped_ids ?? [] : [];
    const freshVersions: string[] = current.fresh_versions ?? [];
    const revisions = freshVersions.map(key=>key.split(":")[0]);
    return {rows,current,pack,refresh,scopedIds,freshVersions,revisions,hasOptionalHit: rows.some(row=>row.priority===5)};
  };
  checkActive();
  const probe = semanticProbe(env,owner,semantic);
  // The counter and the optional source read share a savepoint. Only reads
  // occur between them. The outer transaction releases it at commit/rollback.
  async function countProject() {
    if (!installed || !source.project_id) return null;
    const save = client.query("SAVEPOINT context_optional");
    if (!client.pipeline) await save;
    const [saved, counted] = await Promise.allSettled([save, indexCounts(client,owner,source.project_id)]);
    if (saved.status === "rejected") throw saved.reason;
    if (counted.status === "fulfilled") return counted.value;
    await client.query("ROLLBACK TO SAVEPOINT context_optional");
    return null;
  }
  // Both branches overlap. Only the SQL branch uses this connection.
  async function initialLookup() {
    if (installed && project[0]?.state==="pending") {
      const batch = await probe.batch(project);
      checkActive();
      if (batch) return batch;
    }
    return installed ? probe(readyIds) : {status:"not_installed" as const, matches:[], embedding_ms:null,
      vectorize_ms:null, vector_rows:null, matched_revisions:0};
  }
  const [initial,index] = await measured(timing,"lookup_and_counts",Promise.all([
    timing ? timing.parallel("lookup", initialLookup) : initialLookup(),
    timing ? timing.parallel("counts", countProject) : countProject(),
  ]));
  checkActive();
  const diagnostics: SearchLog = {};
  function observeFresh(fresh: FreshResult) {
    diagnostics.fresh_status=fresh.status;
    diagnostics.fresh_matches=fresh.matches.length;
    diagnostics.fresh_ms=fresh.ms;
  }
  async function compareRecent(result: SemanticLookup, revisions: string[], pending?: Parameters<typeof probe.fresh>[0]) {
    checkActive();
    let sources;
    try {
      sources = pending ? {rows:pending} : await measured(timing,"fresh_read",
        client.query(freshSources(source.draft_versions === true),
          [...filters,source.source_version,source.request_version,revisions]));
    } catch (error) {
      checkActive();
      if (!error || typeof error !== "object" || !("code" in error)
        || (error.code !== "57014" && error.code !== "55P03")) throw error;
      await measured(timing,"recover",client.query("ROLLBACK TO SAVEPOINT context_optional"));
      diagnostics.fresh_status="source_timeout";
    }
    checkActive();
    const comparison = sources?.rows.length ? probe.fresh(sources.rows,result.seen ?? []) : null;
    const fresh = comparison ? await measured(timing,"fresh_compare",comparison) : null;
    checkActive();
    if (fresh) observeFresh(fresh);
    return fresh ?? undefined;
  }

  function observeScoped(scopedIds: string[], scoped: SemanticLookup) {
    diagnostics.scoped_requested=scopedIds.length;
    diagnostics.scoped_found=scoped.seen?.length ?? 0;
    diagnostics.scoped_matches=scoped.matched_revisions;
    diagnostics.scoped_below_threshold=scoped.belowThreshold;
    diagnostics.scoped_rejected=scoped.rejected;
    diagnostics.scoped_status=scoped.status;
    diagnostics.scoped_ms=scoped.vectorize_ms;
  }
  async function readScoped(scopedIds: string[]) {
    checkActive();
    const scoped = await measured(timing,"scoped",probe(scopedIds));
    checkActive();
    observeScoped(scopedIds,scoped);
    return scoped;
  }

  let direct: FreshResult | undefined;
  let lookup: SemanticLookup;
  if ("compare" in initial) {
    direct=initial.compare();
    timing?.mark("fresh_compare");
    diagnostics.project_comparison="batch";
    observeFresh(direct);
    lookup={status:direct.status, matches:[], embedding_ms:initial.embedding_ms, vectorize_ms:null,
      vector_rows:null, matched_revisions:0};
  } else {
    lookup=initial;
    if (readyIds && ["ok","no_hits","vectorize_timeout","vectorize_error"].includes(lookup.status)) {
      diagnostics.project_comparison="indexed";
      observeScoped(readyIds,lookup);
      // The index can lag the database. Read missing parts under a fresh
      // authorization snapshot only after the network round trip.
      if (lookup.seen?.length!==readyIds.length) {
        direct=await compareRecent(lookup,project.map(s=>s.revision));
      }
    }
  }
  let selection = await select(lookup,direct,!diagnostics.project_comparison);
  // Only accelerate a task with no competing optional hits. A later global
  // probe can displace an existing weak hit, so preserve its ranking path.
  const {freshVersions, revisions:recent} = selection;
  const recentPart = (key: string) => recent.includes(key.split(":")[0]);
  const compareFirst = !diagnostics.project_comparison && !!connection && !!input.scope && !!selection.current.project_id
    && selection.refresh && recent.length > 0 && !selection.hasOptionalHit
    && (lookup.status === "ok" || lookup.status === "no_hits")
    && !lookup.seen?.some(recentPart) && selection.scopedIds.every(recentPart);
  // Prefer indexed parts to a new embedding. Re-read the exact source versions
  // after that network call and revalidate all matches together before delivery.
  let scoped = compareFirst && selection.scopedIds.length ? await readScoped(selection.scopedIds) : undefined;
  let combined = scoped ? combineProbes(lookup,scoped) : lookup;
  const early = compareFirst ? await compareRecent(combined,recent,
    !scoped && selection.current.pending_sources?.length === recent.length ? selection.current.pending_sources : undefined) : direct;
  if (compareFirst) selection = await select(combined,early);
  // A single visible part of the final batch clears the propagation hint.
  // Skip the retry only if every originally selected revision and row version
  // was fully compared, even when a provisional hit has already been found.
  const needsRetry = compareFirst && (!selection.hasOptionalHit ||
    !freshVersions.every(key=>early?.complete.includes(key)));
  if (needsRetry || selection.refresh || (!readyIds && lookup.status === "vectorize_timeout")) {
    // Keep the grant transaction short. Reuse the embedding, never a previous
    // result set: the request, authorization and source version may have changed.
    if (!compareFirst && !selection.current.missing_parts && lookup.status !== "vectorize_timeout" && !selection.revisions.length) {
      await measured(timing,"retry_wait",new Promise(resolve=>setTimeout(resolve,300)));
    }
    checkActive();
    const valid = await measured(timing,"retry_check",client.query(`SELECT 1 FROM (${anchor}) a
      WHERE a.source_version=$7 AND a.request_version IS NOT DISTINCT FROM $8::text
        AND (a.document_id IS NULL OR public.context_document_visible($1,a.document_id))
        AND (a.task_id IS NULL OR public.context_task_visible($1,a.task_id))`,
      [...args,source.source_version,source.request_version]));
    checkActive();
    if (!valid.rows.length) throw new BotRequestError("target_unavailable");
    const firstLookup = lookup;
    const next = await measured(timing,"retry_lookup",probe());
    lookup = combineProbes(firstLookup,next);
    combined = scoped ? combineProbes(lookup,scoped) : lookup;
    selection = await select(combined,early);
    Object.assign(diagnostics,{initial_status:firstLookup.status,initial_vectorize_ms:firstLookup.vectorize_ms,
      retry_status:next.status,retry_vectorize_ms:next.vectorize_ms});
  }
  // Read scoped vectors at most once, including when the global retry fails.
  if (!readyIds && !scoped && selection.scopedIds.length && (lookup.status==="ok" || lookup.status==="no_hits")) {
    scoped = await readScoped(selection.scopedIds);
    combined = combineProbes(lookup,scoped);
    selection = await select(combined,early);
  }
  const {revisions} = selection;
  if (!compareFirst && selection.refresh && selection.current.project_id && revisions.length) {
    const fresh = await compareRecent(combined,revisions);
    // The follow-up read covers only unresolved versions. Keep the other
    // offsets for the same final authorization and version check.
    selection = await select(combined, direct && fresh ? {
      ...fresh, matches:direct.matches.concat(fresh.matches), complete:direct.complete.concat(fresh.complete),
    } : fresh ?? direct);
  }
  const {rows,current,pack,refresh} = selection;
  if (compareFirst || diagnostics.project_comparison || diagnostics.retry_status || diagnostics.scoped_status) diagnostics.refresh_suggested=refresh;
  if (refresh) diagnostics.retry_reason=current.index_pending ? "index_pending" : "index_propagating";
  if (installed && current.request_id && current.operation === "create_document_draft") {
    // Record only what survived both budgets. Both callers hold the account
    // transaction until this receipt commits, so a failed receipt yields no pack.
    const sources = [...pack.items, ...(pack.previous_draft ? [pack.previous_draft] : [])];
    await measured(timing,"receipt",recordDeliveredSources(client,owner,sources.map(s=>({
      requestId:current.request_id, id:s.id,
      kind:s.kind==="draft" || s.kind==="style_note" ? "document" : s.kind,
    }))));
  }
  logSemanticSearch(lookup, rows.filter(r => r.id), pack, index, diagnostics);
  return {
    ...pack,
    ...(refresh ? { retry_after_seconds: 30, retry_reason: diagnostics.retry_reason } : {}),
    request: current.request_id ? { id: current.request_id, operation: current.operation } : null,
    scope: { task_id: current.task_id, project_id: current.project_id },
  };
}

export function queryBrowserContextPack(client: Client, session: AuthenticatedSession, input: Input, style: boolean, env: ContextBindings = {}, signal?: AbortSignal) {
  return browser(client, session, false, owner => readPack(client, owner, session.subject, null, contextPackSchema.parse(input), style, env, undefined, signal));
}

export async function queryBotContextPack(client: Client, session: BotSession, input: Input, style: boolean, env: ContextBindings = {}, signal?: AbortSignal, timing?: ContextPackTiming) {
  if (session.kind !== "bot" || !session.connectionId || !session.scopes.includes("context:read")
    || (input.bot_request_id && !session.scopes.includes("bot_requests:read"))) throw new AuthenticationError("Unauthorized");
  return readPack(client, session.userId, session.subject, session.connectionId, contextPackSchema.parse(input), style, env, session.expiresAt, signal, session.contextVisibility, timing);
}
