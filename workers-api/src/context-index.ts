import type { PoolClient } from "pg";
import { z } from "zod";
import { withBotManagementDb } from "./bot-management-db.ts";
import { bounded, embed, enabled, indexingScope, namespace, paragraphs, INDEX_BATCH_SIZE, type ContextBindings } from "./context-embeddings.ts";
import type { Env } from "./types.ts";

type Client = Pick<PoolClient,"query">;
const LOCK_RETRY_SECONDS = [2,5,10];
const ticket = z.strictObject({revision:z.uuid(), lease:z.uuid(),
  lockRetry:z.number().int().min(1).max(LOCK_RETRY_SECONDS.length).optional()});
type Ticket = z.infer<typeof ticket>;
export type ContextBatch = {messages: readonly {body:unknown; ack():void; retry():void}[]};
const MAX_ATTEMPTS = 5;
// Check before limiting the pilot batch and again when consuming a queued revision.
const ownedOrUnassigned = `(s.project_id IS NULL OR EXISTS (
  SELECT 1 FROM projects p WHERE p.id=s.project_id AND p.user_id=s.user_id))`;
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

// The migration cursor is global. A pilot must leave it untouched for the other owners.
// Existing jobs (including failed ones) are durable markers for the selected account.
function backfillOwner(client: Client, owner: string) {
  return transaction(client, async () => {
    let remaining = 32;
    for (const [kind, {table, allowed}] of Object.entries(sources)) {
      const result = await client.query(`WITH page AS MATERIALIZED (
        SELECT s.user_id,s.id FROM ${table} s
        WHERE s.user_id=$1 AND s.id <= (SELECT until_id FROM context_index_progress WHERE kind=$2)
          AND NOT EXISTS (SELECT FROM context_index_jobs j WHERE j.owner_id=$1 AND j.kind=$2
            AND j.source_id=s.id AND j.action='index')
          AND ${ownedOrUnassigned} AND ${allowed}
        ORDER BY s.id LIMIT $3 FOR SHARE OF s SKIP LOCKED
      ) INSERT INTO context_index_jobs(owner_id,kind,source_id,action)
          SELECT user_id,$2,id,'index' FROM page ON CONFLICT DO NOTHING`, [owner,kind,remaining]);
      remaining -= result.rowCount ?? 0;
      if (!remaining) break;
    }
  });
}

function reportFailure() {
  console.error({event:"context_index.failed"});
}

// "ready" covers DB completion after write acknowledgement. Visibility in
// search may follow later. Log only fixed codes, counts and durations.
type AttemptLog = {
  job_action?: "index" | "delete"; kind?: string; attempt?: number;
  outcome: string; reason: string;
  queued_ms?: number | null; started_ms?: number | null; completed_ms?: number | null; duration_ms?: number | null;
};
const ms = (value: unknown) => value === null || value === undefined ? null : Math.max(0, Math.round(Number(value)));
function logAttempt(entry: AttemptLog) {
  try { console.info(JSON.stringify({event:"context_index.attempt", ...entry})); } catch { /* ignore */ }
}
const since = (from: number) => Math.max(0, Math.round(performance.now() - from));

// Persist a lease and reserve every possible external ID *before* a write.
// If a worker crashes after upsert, a retry overwrites the same IDs, and even
// an immediate protection/deletion knows the entire range to remove.
const pausing = `EXISTS (SELECT FROM users u JOIN withdrawal_storage_cleanups w ON w.supabase_id=u.supabase_id
  WHERE u.id=owner_id AND NOT EXISTS (SELECT FROM withdrawn_users x WHERE x.supabase_id=u.supabase_id))`;

// Both dispatchers must reserve exactly the same range before handing off a job.
const leaseDue = `UPDATE context_index_jobs j SET lease=gen_random_uuid(),attempts=attempts+1,
        uncertain=uncertain OR (action='index' AND written>position),
        next_at=clock_timestamp()+interval '5 minutes',
        reserved=CASE WHEN action='index' THEN greatest(reserved,position+$3) ELSE reserved END
        FROM due WHERE j.revision=due.revision RETURNING j.revision,j.lease`;

async function claim(client: Client, scope: string | null): Promise<Ticket[]> {
  return transaction(client, async () => {
    // A paused attempt does not spend the retry budget, even if its consumer crashed.
    await client.query(`UPDATE context_index_jobs SET lease=NULL,attempts=0,next_at=clock_timestamp(),
      uncertain=uncertain OR (action='index' AND written>position)
      WHERE state='pending' AND attempts>0 AND ${pausing}`);
    const expired = await client.query(`UPDATE context_index_jobs SET state='failed',failed_at=clock_timestamp(),lease=NULL
      WHERE state='pending' AND attempts >= $1 AND next_at<=clock_timestamp()
      RETURNING action,kind,attempts,round(extract(epoch FROM clock_timestamp()-queued_at)*1000)::float8 AS queued_ms`,[MAX_ATTEMPTS]);
    if (expired.rowCount) reportFailure();
    for (const row of expired.rows) logAttempt({job_action:row.action, kind:row.kind, attempt:row.attempts,
      outcome:"failed", reason:"lease_expired", queued_ms:ms(row.queued_ms), started_ms:null, completed_ms:ms(row.queued_ms)});
    // At most eight hourly rechecks. Give both live writes and urgent
    // removals eight slots before filling spare capacity with removals first.
    const result = await client.query(`WITH candidates AS (
        SELECT lane.priority,work.revision,work.next_at FROM
          (VALUES ('delete',false,0,32),('index',false,1,32),('delete',true,2,8)) lane(action,watch,priority,slots)
        CROSS JOIN LATERAL (
          SELECT revision,next_at FROM context_index_jobs
          WHERE state='pending' AND next_at<=clock_timestamp() AND attempts<$2 AND NOT ${pausing}
            AND action=lane.action AND rechecking=lane.watch AND (action='delete' OR $1::boolean OR owner_id=$4::bigint)
          ORDER BY next_at,revision LIMIT lane.slots FOR UPDATE SKIP LOCKED
        ) work
      ), due AS (
        SELECT revision FROM candidates
        ORDER BY (row_number() OVER (PARTITION BY priority ORDER BY next_at,revision)>8),
          priority,next_at,revision LIMIT 32
      ) ${leaseDue}`,[scope==="all",MAX_ATTEMPTS,INDEX_BATCH_SIZE,scope==="all" ? null : scope]);
    return result.rows as Ticket[];
  });
}

async function fail(client:Client, work:Ticket, possibleWrite=false, reason="processing_error", timing: Partial<AttemptLog> = {}) {
  const failed = await transaction(client, () => client.query(`UPDATE context_index_jobs SET lease=NULL,
      uncertain=uncertain OR (action='index' AND $4::boolean),
      state=CASE WHEN attempts >= $3 THEN 'failed' ELSE 'pending' END,
      failed_at=CASE WHEN attempts >= $3 THEN clock_timestamp() END,
      next_at=clock_timestamp()+interval '1 minute'*power(2,attempts-1)
    WHERE revision=$1 AND lease=$2 RETURNING state,action,kind,attempts,
      round(extract(epoch FROM clock_timestamp()-queued_at)*1000)::float8 AS queued_ms`,[work.revision,work.lease,MAX_ATTEMPTS,possibleWrite]));
  const row = failed.rows[0];
  if (row?.state === "failed") reportFailure();
  if (row) logAttempt({job_action:row.action, kind:row.kind, attempt:row.attempts,
    outcome: row.state === "failed" ? "failed" : "retry", reason, ...timing, completed_ms: ms(row.queued_ms)});
}

export async function dispatchContext(client: Client, env: ContextBindings) {
  if (!env.CONTEXT_QUEUE?.send || !env.VECTORIZE?.deleteByIds || !env.VECTORIZE.getByIds) return;
  const scope = indexingScope(env);
  // A locked backfill page must not block unrelated protection/deletion jobs.
  if (scope === "all") await backfillContext(client).catch(reportFailure);
  else if (scope) await backfillOwner(client,scope).catch(reportFailure);
  await enqueue(client,env,await claim(client,scope),"cron");
}

async function enqueue(client: Client, env: ContextBindings, tickets: Ticket[],
  origin: "cron" | "save" | "continued" | "lock_retry", lockRetry=0) {
  const delaySeconds = LOCK_RETRY_SECONDS[lockRetry-1];
  let sent = 0;
  for (const work of tickets) {
    try {
      if (delaySeconds) await env.CONTEXT_QUEUE!.send({...work,lockRetry},{delaySeconds});
      else await env.CONTEXT_QUEUE!.send(work);
      sent++;
    }
    catch { await fail(client,work,false,"queue_send_error"); }
  }
  if (sent) {
    try { console.info(JSON.stringify({event:"context_index.dispatch",origin,sent,delay_seconds:delaySeconds ?? 0})); }
    catch { /* Diagnostics must not affect delivery. */ }
  }
}

type SourceKind = keyof typeof sources;
export type ContextSave = (kind: SourceKind, ids: string[]) => void;
export type ContextExecution = {waitUntil(promise: Promise<unknown>): void};

// A save never runs the global backfill or takes over a lease, retry or deletion.
// The SQL trigger already committed the jobs. A missed wake-up is recovered by cron.
export async function dispatchSavedContext(client: Client, env: ContextBindings, owner: string, kind: SourceKind, ids: string[], revision?: string, lockRetry=0) {
  if (!enabled(env,owner) || !ids.length) return;
  const tickets = await transaction(client, () => client.query<Ticket>(`WITH due AS (
    SELECT revision FROM context_index_jobs
    WHERE owner_id=$1 AND kind=$2 AND source_id=ANY($4::bigint[]) AND action='index'
      AND state='pending' AND attempts=0 AND lease IS NULL AND next_at<=clock_timestamp()
      AND ($5::uuid IS NULL OR revision=$5) AND NOT ${pausing}
    ORDER BY next_at,revision LIMIT 50 FOR UPDATE SKIP LOCKED
  ) ${leaseDue}`, [owner,kind,INDEX_BATCH_SIZE,ids,revision ?? null]));
  await enqueue(client,env,tickets.rows,lockRetry ? "lock_retry" : revision ? "continued" : "save",lockRetry);
}

export function scheduleSavedContext(env: Env, ctx: ContextExecution | undefined, owner: string, kind: SourceKind, ids: string[]) {
  if (!ctx || !ids.length || !env.HYPERDRIVE_WRITER?.connectionString || !enabled(env,owner)) return;
  try {
    ctx.waitUntil(withBotManagementDb(env,c=>dispatchSavedContext(c,env,owner,kind,ids)).catch(reportFailure));
  } catch { reportFailure(); }
}

export function scheduleContextIndex(env: Env, ctx:{waitUntil(promise:Promise<unknown>):void}) {
  if (!env.HYPERDRIVE_WRITER?.connectionString || !env.CONTEXT_QUEUE?.send || !env.VECTORIZE?.deleteByIds || !env.VECTORIZE.getByIds) return;
  ctx.waitUntil(withBotManagementDb(env, c => dispatchContext(c,env)).catch(reportFailure));
}

type Job = Ticket & {
  attempts:number; action:"index"|"delete"; kind:keyof typeof sources; owner_id:string; source_id:string;
  position:number; reserved:number; written:number; uncertain:boolean; rechecking:boolean; deletion_pending:boolean; checked_through:number; source_version:string|null;
};

// Vectorize acknowledges an asynchronous mutation. A missing receipt leaves
// the job retryable. Even after acknowledgement, search checks the DB version.
class StageError extends Error {
  readonly reason: string;
  constructor(reason: string) { super(reason); this.reason = reason; }
}
async function stage<T>(reason: string, fn: () => Promise<T>): Promise<T> {
  try { return await fn(); }
  catch (error) {
    throw new StageError(error instanceof Error && error.message === "Context service timeout" ? reason + "_timeout" : reason + "_error");
  }
}

async function mutate(fn: () => Promise<unknown>) {
  const receipt = await stage("vectorize", () => bounded(fn, 2500)) as {mutationId?:unknown} | null;
  if (typeof receipt?.mutationId !== "string" || !receipt.mutationId) throw new StageError("vectorize_receipt_missing");
}

async function present(env: ContextBindings, ids: string[]) {
  const rows = await stage("vectorize", () => bounded(() => env.VECTORIZE!.getByIds(ids),2500));
  if (!Array.isArray(rows) || rows.some(row => !ids.includes(row?.id))) throw new Error("Invalid vector read");
  return new Set(rows.map(row => row.id));
}

function removalIds({revision,position,reserved}: Pick<Job,"revision"|"position"|"reserved">) {
  return Array.from({length:Math.min(64,reserved-position)},(_,i)=>revision+":"+(position+i));
}

// Persist observations *before* issuing the deletion. A crash, a lost delete
// receipt, or a delayed delete must not turn a known write into a late write.
async function observeWrites(c:Client,env:ContextBindings,work:Ticket) {
  const result=await c.query(`SELECT revision,position,reserved,written,owner_id::text FROM context_index_jobs
    WHERE revision=$1 AND lease=$2 AND action='delete' AND state='pending' AND next_at>clock_timestamp()
      AND NOT uncertain AND written>position AND checked_through<least(written,position+64)
    FOR UPDATE`,[work.revision,work.lease]);
  const job=result.rows[0];
  if (!job || await paused(c,job.owner_id)) return;
  const expected=removalIds(job).slice(0,job.written-job.position);
  const seen=await present(env,expected);
  await c.query(`UPDATE context_index_jobs SET checked_through=$2,uncertain=$3 WHERE revision=$1`,
    [work.revision,job.position+expected.length,expected.some(id=>!seen.has(id))]);
}

async function purge(c: Client, env: ContextBindings, job: Job): Promise<Outcome> {
  const {revision,position,reserved,uncertain:watch} = job;
  const ids = removalIds(job);
  if (ids.length) {
    const checkFirst = job.deletion_pending || job.rechecking;
    let remaining = !checkFirst || (await present(env,ids)).size>0;
    // A confirmed write has no late copy to re-delete. Poll its accepted
    // mutation. For uncertain writes, a reappearance needs a new deletion.
    const submit = remaining && (!job.deletion_pending || watch);
    if (submit) {
      await mutate(() => env.VECTORIZE!.deleteByIds(ids));
      remaining = (await present(env,ids)).size>0;
    }
    if (remaining) {
      // The mutation and read both succeeded. Propagation delay alone must
      // not consume the failure budget or turn this into an hourly recheck.
      await c.query(`UPDATE context_index_jobs SET lease=NULL,deletion_pending=true,attempts=$2,
        next_at=clock_timestamp()+interval '2 minutes' WHERE revision=$1`,[revision,submit ? 1 : 0]);
      return {outcome:"progress", reason:"removal_pending"};
    }
  }
  const next = position+ids.length;
  if (next===reserved && !watch) {
    await c.query("DELETE FROM context_index_jobs WHERE revision=$1",[revision]);
    return {outcome:"removed", reason:"ok"};
  }
  const swept = next===reserved;
  await c.query(`UPDATE context_index_jobs SET position=$2,lease=NULL,attempts=0,uncertain=$3,
      rechecking=rechecking OR $4,deletion_pending=false,spans='{}',source_version=NULL,
      next_at=clock_timestamp()+CASE WHEN $4 THEN interval '1 hour' ELSE interval '0' END
    WHERE revision=$1`,[revision,swept ? 0 : next,watch,swept]);
  return swept ? {outcome:"recheck", reason:"ok"} : {outcome:"progress", reason:"more_parts"};
}

// Use the same two locks and order as the account operations. Never wait
// for an exclusive account lock while holding a job it might need to retire.
async function paused(c: Client, owner:string) {
  const account = await c.query("SELECT supabase_id::text AS subject FROM users WHERE id=$1",[owner]);
  const subject = account.rows[0]?.subject;
  if (!subject) return false;
  const storage = await c.query("SELECT pg_try_advisory_xact_lock_shared(hashtextextended($1::text,0)) AS ok",["storage-upload:"+subject]);
  if (!storage.rows[0].ok) return "storage_busy";
  const lock = await c.query("SELECT pg_try_advisory_xact_lock_shared(hashtext($1::text)) AS ok",["account:"+subject]);
  if (!lock.rows[0].ok) return "account_busy";
  const block = await c.query(`SELECT FROM withdrawal_storage_cleanups w WHERE w.supabase_id=$1
    AND NOT EXISTS(SELECT FROM withdrawn_users x WHERE x.supabase_id=w.supabase_id)`,[subject]);
  return block.rowCount ? "withdrawal_pending" : false;
}

type Outcome = {outcome: string; reason: string};
async function applyJob(c: Client, env: ContextBindings, job: Job): Promise<Outcome> {
  const {owner_id,source_id,revision,position} = job;
  const pause = job.action==="index" && !enabled(env,owner_id) ? "disabled" : await paused(c,owner_id);
  if (pause) {
    await c.query("UPDATE context_index_jobs SET lease=NULL,attempts=0,written=CASE WHEN action='index' THEN position ELSE written END,next_at=clock_timestamp() WHERE revision=$1",[revision]);
    return {outcome:"deferred", reason:pause};
  }
  if (job.action==="delete") {
    // The account may have resumed after the observation transaction.
    if (!job.uncertain && job.checked_through<Math.min(job.written,position+64)) {
      await c.query("UPDATE context_index_jobs SET lease=NULL,attempts=0,next_at=clock_timestamp() WHERE revision=$1",[revision]);
      return {outcome:"deferred", reason:"observation_pending"};
    }
    return purge(c,env,job);
  }
  const source = sources[job.kind];
  const {rows} = await c.query(`SELECT s.xmin::text AS version,${source.text} FROM ${source.table} s
    JOIN users u ON u.id=s.user_id WHERE s.user_id=$1 AND s.id=$2 AND ${source.allowed}
      AND ${ownedOrUnassigned}
      AND NOT EXISTS(SELECT 1 FROM withdrawn_users w WHERE w.supabase_id=u.supabase_id)
      AND NOT EXISTS(SELECT 1 FROM withdrawal_storage_cleanups w WHERE w.supabase_id=u.supabase_id)`,[owner_id,source_id]);
  const row = rows[0];
  if (!row || (job.source_version && job.source_version !== row.version)) {
    await c.query(`UPDATE context_index_jobs SET action='delete',written=position,position=0,attempts=0,lease=NULL,
      next_at=clock_timestamp() WHERE revision=$1`,[revision]);
    return {outcome:"superseded", reason: row ? "source_changed" : "source_unavailable"};
  }
  let i=0, more=false;
  const texts:string[] = [], spans:number[] = [];
  for (const part of paragraphs(row.title,row.body ?? "")) {
    if (i++ < position) continue;
    if (texts.length === INDEX_BATCH_SIZE) { more=true; break; }
    texts.push(part.text);
    spans.push(part.start,part.length);
  }
  if (texts.length) {
    const vectors = await stage("embedding", () => bounded(() => embed(env.AI!,texts),2000));
    await mutate(() => env.VECTORIZE!.upsert(vectors.map((values,index) => ({
      id:revision+":"+(position+index), namespace:namespace(owner_id), values,
    }))));
  }
  await c.query(`UPDATE context_index_jobs SET position=$2,written=$2,spans=spans||$3::integer[],source_version=$4,
    state=$5,lease=NULL,attempts=0,next_at=clock_timestamp() WHERE revision=$1`,
    [revision,position+texts.length,spans,row.version,more?"pending":"ready"]);
  return more ? {outcome:"progress", reason:"more_parts"} : {outcome:"ready", reason:"ok"};
}

export async function processContextTicket(client:Client, env:ContextBindings, work:Ticket) {
  const startedAt = performance.now();
  let timing: Partial<AttemptLog> = {};
  let result: Outcome | null = null;
  let seen: Job | null = null;
  try {
    // Persist a possible external write *only* when a consumer starts.
    // A source edit can safely discard an untouched notification. A crash
    // after this commit is indistinguishable from a lost acknowledgement.
    // Even a paused account can resume before the next transaction. Always
    // reserve first, then check withdrawal under the account locks in applyJob.
    await transaction(client, async () => {
      const reserved = await client.query(`UPDATE context_index_jobs SET written=reserved
        WHERE revision=$1 AND lease=$2 AND action='index' AND state='pending' AND next_at>clock_timestamp()`,
        [work.revision,work.lease]);
      if (!reserved.rowCount) await observeWrites(client,env,work);
    });
    await transaction(client, async () => {
      // The same row is invalidated by every source change. Keep the lock until
      // the bounded external call ends. A stale delivery cannot read any source.
      const row = await client.query(`SELECT revision,lease,owner_id::text,kind,source_id::text,action,
        position,reserved,written,uncertain,rechecking,checked_through,deletion_pending,source_version,attempts,
        round(extract(epoch FROM clock_timestamp()-queued_at)*1000)::float8 AS queued_ms FROM context_index_jobs WHERE revision=$1 AND lease=$2
        AND state='pending' AND next_at>clock_timestamp() FOR UPDATE`,[work.revision,work.lease]);
      if (row.rows[0]) {
        seen = row.rows[0];
        // The DB age already includes reservation or deletion checks. Align
        // it with the start of this attempt before adding its full duration.
        const age = ms(row.rows[0].queued_ms);
        const start = age === null ? null : Math.max(0, age - since(startedAt));
        timing = {queued_ms: start, started_ms: start};
        result = await applyJob(client,env,row.rows[0] as Job);
      }
    });
  } catch (error) {
    const reason = error instanceof StageError ? error.reason : "processing_error";
    await fail(client,work,true,reason,{...timing, duration_ms: since(startedAt)});
    return;
  }
  const done: Outcome = result ?? {outcome:"skipped", reason:"stale_lease"};
  const job = seen as Job | null;
  const duration = since(startedAt);
  logAttempt({...(job ? {job_action:job.action, kind:job.kind, attempt:job.attempts} : {}),
    ...done, ...timing, duration_ms: duration, completed_ms: timing.started_ms == null ? null : timing.started_ms + duration});
  // Each batch commits before the next lease. Edits invalidate the revision,
  // and delete/recheck jobs keep their original scheduling policy.
  const busy = done.reason === "storage_busy" || done.reason === "account_busy";
  const lockRetry = busy ? (work.lockRetry ?? 0)+1 : 0;
  if (job?.action === "index" && (done.reason === "more_parts" || (busy && lockRetry <= LOCK_RETRY_SECONDS.length))) {
    // Re-reserve after commit. No sleep under a DB lock, and cron can pick up
    // an unleased revision if contention persists or the source changes.
    await dispatchSavedContext(client,env,job.owner_id,job.kind,[job.source_id],work.revision,lockRetry).catch(reportFailure);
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
