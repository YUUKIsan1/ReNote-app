import type { PoolClient } from "pg";
import { z } from "zod";
import { withBotManagementDb } from "./bot-management-db.ts";
import { bounded, embed, enabled, namespace, paragraphs, type ContextBindings } from "./context-embeddings.ts";
import type { Env } from "./types.ts";

type Client = Pick<PoolClient,"query">;
const ticket = z.strictObject({revision:z.uuid(), lease:z.uuid()});
type Ticket = z.infer<typeof ticket>;
export type ContextBatch = {messages: readonly {body:unknown; ack():void; retry():void}[]};
const PARTS = 8;
const MAX_ATTEMPTS = 5;
const sources = {
  task: { table:"tasks", allowed:"public.context_task_visible(s.user_id,s.id)",
    text:"s.title, concat_ws(E'\\n',s.objective,s.description) AS body" },
  document: { table:"documents", allowed:"public.context_document_visible(s.user_id,s.id)",
    text:"s.title, s.excerpt AS body" },
  memo: { table:"memos", allowed:"NOT s.protection_enabled", text:"NULL::text AS title, s.memo_text AS body" },
};

async function transaction<T>(client: Client, fn: () => Promise<T>) {
  await client.query("BEGIN");
  try {
    await client.query("SET LOCAL renote.context_index_worker='on'; SET LOCAL lock_timeout='1s'; SET LOCAL statement_timeout='3s'");
    const value = await fn();
    await client.query("COMMIT");
    return value;
  } catch (e) {
    await client.query("ROLLBACK");
    throw e;
  }
}

// Lock the source before creating a job. Concurrent edits either win first or
// invalidate this revision when their AFTER trigger runs. Never skip a source ID.
export function backfillContext(client: Client, limit = 32) {
  return transaction(client, async () => {
    const next = await client.query(`SELECT kind,last_id,until_id FROM context_index_progress
      WHERE last_id<until_id ORDER BY last_id,kind LIMIT 1 FOR UPDATE SKIP LOCKED`);
    const row = next.rows[0];
    if (!row) return 0;
    const {table, allowed} = sources[row.kind as keyof typeof sources];
    const batch = await client.query(`WITH page AS MATERIALIZED (
        SELECT s.id,s.user_id,${allowed} AS allowed FROM ${table} s
        WHERE s.id>$1 AND s.id<=$2 ORDER BY s.id LIMIT $3 FOR SHARE OF s
      ), added AS (
        INSERT INTO context_index_jobs(owner_id,kind,source_id,action)
          SELECT user_id,$4,id,'index' FROM page WHERE allowed
          ON CONFLICT DO NOTHING
      ) SELECT max(id)::text AS last_id,count(*)::int AS n FROM page`,
    [row.last_id,row.until_id,Math.min(100,Math.max(1,limit)),row.kind]);
    const {last_id, n} = batch.rows[0];
    await client.query("UPDATE context_index_progress SET last_id=$1 WHERE kind=$2",[last_id ?? row.until_id,row.kind]);
    return n as number;
  });
}

function reportFailure() {
  console.error({event:"context_index.failed"});
}

// Persist a lease and reserve every possible external ID *before* a write.
// If a worker crashes after upsert, a retry overwrites the same IDs, and even
// an immediate protection/deletion knows the entire range to remove.
async function claim(client: Client, indexing: boolean): Promise<Ticket[]> {
  return transaction(client, async () => {
    const expired = await client.query(`UPDATE context_index_jobs SET state='failed',failed_at=clock_timestamp(),lease=NULL
      WHERE state='pending' AND attempts >= $1 AND next_at<=clock_timestamp()`,[MAX_ATTEMPTS]);
    if (expired.rowCount) reportFailure();
    const result = await client.query(`WITH due AS (
        SELECT revision FROM context_index_jobs WHERE state='pending' AND next_at<=clock_timestamp()
          AND ($1::boolean OR action='delete') AND attempts<$2
        ORDER BY (action='delete') DESC,next_at,revision LIMIT 32 FOR UPDATE SKIP LOCKED
      ) UPDATE context_index_jobs j SET lease=gen_random_uuid(),attempts=attempts+1,
        next_at=clock_timestamp()+interval '5 minutes',
        reserved=CASE WHEN action='index' THEN greatest(reserved,position+$3) ELSE reserved END
        FROM due WHERE j.revision=due.revision RETURNING j.revision,j.lease`,[indexing,MAX_ATTEMPTS,PARTS]);
    return result.rows as Ticket[];
  });
}

async function fail(client:Client, work:Ticket) {
  const failed = await transaction(client, () => client.query(`UPDATE context_index_jobs SET lease=NULL,
      state=CASE WHEN attempts >= $3 THEN 'failed' ELSE 'pending' END,
      failed_at=CASE WHEN attempts >= $3 THEN clock_timestamp() END,
      next_at=clock_timestamp()+interval '1 minute'*power(2,attempts-1)
    WHERE revision=$1 AND lease=$2 RETURNING state`,[work.revision,work.lease,MAX_ATTEMPTS]));
  if (failed.rows[0]?.state === "failed") reportFailure();
}

export async function dispatchContext(client: Client, env: ContextBindings) {
  if (!env.CONTEXT_QUEUE?.send || !env.VECTORIZE?.deleteByIds) return;
  const indexing = enabled(env);
  // A locked backfill page must not block unrelated protection/deletion jobs.
  if (indexing) await backfillContext(client).catch(reportFailure);
  const tickets = await claim(client,indexing);
  for (const work of tickets) {
    try { await env.CONTEXT_QUEUE.send(work); }
    catch { await fail(client,work); }
  }
}

export function scheduleContextIndex(env: Env, ctx:{waitUntil(promise:Promise<unknown>):void}) {
  if (!env.HYPERDRIVE_WRITER?.connectionString || !env.CONTEXT_QUEUE?.send || !env.VECTORIZE?.deleteByIds) return;
  ctx.waitUntil(withBotManagementDb(env, c => dispatchContext(c,env)).catch(reportFailure));
}

type Job = Ticket & {
  action:"index"|"delete"; kind:keyof typeof sources; owner_id:string; source_id:string;
  position:number; reserved:number; source_version:string|null;
};

// Vectorize acknowledges an asynchronous mutation. A missing receipt leaves
// the job retryable. Even after acknowledgement, search checks the DB version.
async function mutate(fn: () => Promise<unknown>) {
  const receipt = await bounded(fn, 2500) as {mutationId?:unknown} | null;
  if (typeof receipt?.mutationId !== "string" || !receipt.mutationId) throw new Error("Missing mutation receipt");
}

async function applyJob(c: Client, env: ContextBindings, job: Job) {
  const {owner_id,source_id,revision,position,reserved} = job;
  if (job.action === "delete") {
    const n = Math.min(500,reserved-position);
    if (n) await mutate(() => env.VECTORIZE!.deleteByIds(
      Array.from({length:n},(_,i) => revision+":"+(position+i))));
    if (position+n === reserved) await c.query("DELETE FROM context_index_jobs WHERE revision=$1",[revision]);
    else await c.query(`UPDATE context_index_jobs SET position=$2,lease=NULL,attempts=0,next_at=clock_timestamp()
      WHERE revision=$1`,[revision,position+n]);
    return;
  }
  if (!enabled(env)) {
    await c.query("UPDATE context_index_jobs SET lease=NULL,attempts=0,next_at=clock_timestamp() WHERE revision=$1",[revision]);
    return;
  }
  const source = sources[job.kind];
  const {rows} = await c.query(`SELECT s.xmin::text AS version,${source.text} FROM ${source.table} s
    JOIN users u ON u.id=s.user_id WHERE s.user_id=$1 AND s.id=$2 AND ${source.allowed}
      AND (s.project_id IS NULL OR EXISTS(SELECT 1 FROM projects p WHERE p.id=s.project_id AND p.user_id=s.user_id))
      AND NOT EXISTS(SELECT 1 FROM withdrawn_users w WHERE w.supabase_id=u.supabase_id)
      AND NOT EXISTS(SELECT 1 FROM withdrawal_storage_cleanups w WHERE w.supabase_id=u.supabase_id)`,[owner_id,source_id]);
  const row = rows[0];
  if (!row || (job.source_version && job.source_version !== row.version)) {
    await c.query(`UPDATE context_index_jobs SET action='delete',position=0,attempts=0,lease=NULL,
      next_at=clock_timestamp() WHERE revision=$1`,[revision]);
    return;
  }
  let i=0, more=false;
  const texts:string[] = [], spans:number[] = [];
  for (const part of paragraphs(row.title,row.body ?? "")) {
    if (i++ < position) continue;
    if (texts.length === PARTS) { more=true; break; }
    texts.push(part.text);
    spans.push(part.start,part.length);
  }
  if (texts.length) {
    const vectors = await bounded(() => embed(env.AI!,texts),2000);
    await mutate(() => env.VECTORIZE!.upsert(vectors.map((values,index) => ({
      id:revision+":"+(position+index), namespace:namespace(owner_id), values,
    }))));
  }
  await c.query(`UPDATE context_index_jobs SET position=$2,spans=spans||$3::integer[],source_version=$4,
    state=$5,lease=NULL,attempts=0,next_at=clock_timestamp() WHERE revision=$1`,
    [revision,position+texts.length,spans,row.version,more?"pending":"ready"]);
}

export async function processContextTicket(client:Client, env:ContextBindings, work:Ticket) {
  try {
    await transaction(client, async () => {
      // The same row is invalidated by every source change. Keep the lock until
      // the bounded external call ends. A stale delivery cannot read any source.
      const row = await client.query(`SELECT revision,lease,owner_id::text,kind,source_id::text,action,
        position,reserved,source_version FROM context_index_jobs WHERE revision=$1 AND lease=$2
        AND state='pending' AND next_at>clock_timestamp() FOR UPDATE`,[work.revision,work.lease]);
      if (row.rows[0]) await applyJob(client,env,row.rows[0] as Job);
    });
  } catch {
    await fail(client,work);
  }
}

export async function consumeContextBatch(batch:ContextBatch, env:Env) {
  for (const message of batch.messages) {
    const work = ticket.safeParse(message.body);
    if (!work.success) { message.ack(); continue; }
    try {
      await withBotManagementDb(env, c => processContextTicket(c,env,work.data));
      message.ack();
    } catch {
      // The durable lease is reclaimed even if the queue exhausts delivery retries.
      message.retry();
    }
  }
}
