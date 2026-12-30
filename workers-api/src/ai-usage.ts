import type { PoolClient } from "pg";
import { usageLabels, type UsageKind, type UsageReport, type UsageTotals } from "../../shared/ai-usage.ts";
import { tokyoDay } from "../../shared/task-line.ts";
import { withBotManagementDb } from "./bot-management-db.ts";
import type { Env } from "./types.ts";

type Client = Pick<PoolClient, "query">;
export type UsageEnv = Pick<Env, "AI_USAGE_ENABLED" | "AI_USAGE_DAILY_LIMITS">;
const kinds = Object.keys(usageLabels) as UsageKind[];
const defaults = {
  context: 2000,
  embedding: 10000,
  quality: 1000,
  parse: 1000,
  summary: 1000,
  suggest: 1000,
  request: 1000,
};
export function limits(env: UsageEnv, owner?: string) {
  const result = { ...defaults };
  try {
    const configured = JSON.parse(env.AI_USAGE_DAILY_LIMITS || "{}");
    const personal = owner && /^[1-9]\d*$/.test(owner) ? configured?.by_user?.[owner] : undefined;
    for (const source of [configured, personal]) {
      for (const key of kinds) {
        const n = source?.[key];
        if (Number.isSafeInteger(n) && n >= 0 && n <= 100_000_000) result[key] = n;
      }
    }
  } catch {
    /* An incomplete configuration retains the defaults. */
  }
  return result;
}

export const bytes = (text: string) => new TextEncoder().encode(text).length;
export function usageWindow(now = Date.now()) {
  const day = tokyoDay(now);
  const reset = new Date(day + "T15:00:00.000Z").toISOString();
  return { day, since: tokyoDay(now - 29 * 86400000), reset };
}

export async function usageReport(c: Client, owner: string, env: UsageEnv): Promise<UsageReport> {
  const window = usageWindow();
  const cap = limits(env, owner);
  // A worker may have stopped between saving a request and flushing its
  // aggregates. An owner report can resume those batches, including yesterday's.
  const queue = pending.get(env);
  if (queue) {
    const batches = await optional(c, async () => (await c.query(
      `SELECT day::text, current_setting('renote.bot_subject',true) AS subject
         FROM ai_usage_request_pending WHERE user_id=$1 AND day BETWEEN $2 AND $3 AND calls>0 ORDER BY day`,
      [owner, window.since, window.day],
    )).rows);
    for (const row of batches ?? []) enqueueMerge(queue, owner, row.day, row.subject);
  }
  const { rows } = await c.query(
    `SELECT kind, day=$2::date AS today, sum(calls) AS calls, sum(input_bytes) AS input_bytes,
    sum(output_bytes) AS output_bytes, sum(elapsed_ms) AS elapsed_ms
    FROM ai_usage_daily WHERE user_id=$1 AND day BETWEEN $3::date AND $2::date GROUP BY kind,day=$2::date`,
    [owner, window.day, window.since],
  );
  const zero = (): UsageTotals => ({ count: 0, input_bytes: 0, output_bytes: 0, elapsed_ms: 0 });
  const items = kinds.map((kind) => ({ kind, limit: cap[kind], today: zero(), last30: zero() }));
  for (const row of rows) {
    const item = items.find((i) => i.kind === row.kind);
    if (!item) continue;
    for (const totals of row.today ? [item.today, item.last30] : [item.last30]) {
      totals.count += Number(row.calls);
      totals.input_bytes += Number(row.input_bytes);
      totals.output_bytes += Number(row.output_bytes);
      totals.elapsed_ms += Number(row.elapsed_ms);
    }
  }
  return { ...window, items };
}

// All callers hold a transaction with an authenticated account or a validated
// background job. A missing migration or a busy counter must not abort it.
async function optional<T>(c: Client, run: () => Promise<T>, busy?: T, retry = false) {
  await c.query("SAVEPOINT daily_usage");
  try {
    const previous = (await c.query("SHOW lock_timeout")).rows[0].lock_timeout;
    await c.query(retry ? "SET LOCAL lock_timeout='1500ms'" : "SET LOCAL lock_timeout='50ms'");
    const value = await run();
    await c.query("SELECT set_config('lock_timeout',$1,true)", [previous]);
    return value;
  } catch (err) {
    await c.query("ROLLBACK TO SAVEPOINT daily_usage");
    const code = (err as { code?: string }).code;
    if (code === "55P03" || code === "57014" || code === "40P01") return busy;
  } finally {
    await c.query("RELEASE SAVEPOINT daily_usage");
  }
}

type Counter = { reservedInput?: number; deferredInput?: number; owner: string; subject: string; kind: UsageKind; day: string };
type Completion = Counter & { mergeRequests?: boolean; output: number; elapsed: number };
export type Meter = { limited: boolean; day: string; reset: string; counter?: Counter; start: number; busy?: boolean };
const pending = new WeakMap<UsageEnv, Completion[]>();

// Only the decision about the next slot belongs on the HTTP request path.
// Finish size and timing after the request transaction commits, without
// retaining input, output, the caller's client or any source identifiers.
export function collectUsage(env: Env, ctx?: { waitUntil(p: Promise<unknown>): void }, db = withBotManagementDb) {
  if (!ctx || env.AI_USAGE_ENABLED !== "true" || !env.HYPERDRIVE_WRITER?.connectionString) return;
  const scoped = { ...env };
  const queue: Completion[] = [];
  pending.set(scoped, queue);
  return {
    env: scoped,
    flush() {
      if (!pending.delete(scoped) || !queue.length) return;
      try {
        ctx.waitUntil(
          db(env, async (c) => {
            await c.query("BEGIN");
            try {
              await c.query("SET LOCAL renote.bot_request_actor='browser'");
              await c.query(
                queue.some((row) => row.mergeRequests || row.deferredInput !== undefined)
                  ? "SET LOCAL lock_timeout='2s'; SET LOCAL statement_timeout='3s'"
                  : "SET LOCAL lock_timeout='50ms'; SET LOCAL statement_timeout='500ms'",
              );
              for (const row of queue) {
                await c.query("SELECT set_config('renote.bot_subject',$1,true)", [row.subject]);
                await update(c, row);
              }
              await c.query("COMMIT");
            } catch {
              await c.query("ROLLBACK");
            }
          }).catch(() => {}),
        );
      } catch {
        /* The response and the reserved count are independent. */
      }
    },
  };
}

function enqueueMerge(queue: Completion[], owner: string, day: string, subject: string) {
  if (!queue.some(row => row.mergeRequests && row.owner === owner && row.day === day)) {
    queue.push({ owner, day, subject, kind: "request", mergeRequests: true, output: 0, elapsed: 0 });
  }
}

// Never wait for the ordinary request row while holding the pending row.
// Concurrent flushes consume the same day's pending totals at most once.
async function mergeRequests(c: Client, row: Counter) {
  const args = [row.owner, row.day];
  await c.query("SELECT FROM ai_usage_daily WHERE user_id=$1 AND day=$2 AND kind='request' FOR UPDATE", args);
  await c.query(
    `WITH batch AS (
       SELECT * FROM ai_usage_request_pending WHERE user_id=$1 AND day=$2 AND calls>0 FOR UPDATE
     ), moved AS (
       INSERT INTO ai_usage_daily AS d(user_id,day,kind,calls,input_bytes,output_bytes,elapsed_ms)
       SELECT user_id,day,kind,calls,input_bytes,output_bytes,elapsed_ms FROM batch
       ON CONFLICT (user_id,day,kind) DO UPDATE SET calls=d.calls+excluded.calls,
         input_bytes=d.input_bytes+excluded.input_bytes,output_bytes=d.output_bytes+excluded.output_bytes,
         elapsed_ms=d.elapsed_ms+excluded.elapsed_ms RETURNING user_id,day
     )
     UPDATE ai_usage_request_pending p SET calls=0,input_bytes=0,output_bytes=0,elapsed_ms=0
       FROM moved m WHERE p.user_id=m.user_id AND p.day=m.day`,
    args,
  );
}

async function deferRequest(c: Client, env: UsageEnv, row: Counter, input: number, output: number, elapsed: number) {
  const staged = await optional(c, async () => {
    await c.query(
      `INSERT INTO ai_usage_request_pending AS p(user_id,day,kind,calls,input_bytes,output_bytes,elapsed_ms)
         VALUES ($1,$2,'request',1,$3,$4,$5)
       ON CONFLICT (user_id,day,kind) DO UPDATE SET calls=p.calls+1,input_bytes=p.input_bytes+excluded.input_bytes,
         output_bytes=p.output_bytes+excluded.output_bytes,elapsed_ms=p.elapsed_ms+excluded.elapsed_ms`,
      [row.owner, row.day, input, output, elapsed],
    );
    return true;
  });
  if (staged) {
    const queue = pending.get(env);
    if (queue) enqueueMerge(queue, row.owner, row.day, row.subject);
    else await optional(c, () => mergeRequests(c, row));
  }
  return staged;
}

// Read the confirmed and pending totals in one snapshot. An interrupted
// background flush can be picked up by another request, even on another worker.
async function requestState(c: Client, env: UsageEnv, owner: string, day: string, limit: number) {
  const state = await optional(c, async () =>
    (await c.query(
      `SELECT current_setting('renote.bot_subject',true) AS subject,
         EXISTS(SELECT FROM ai_usage_daily WHERE user_id=$1 AND day=$2 AND kind='request' AND calls>=$3) AS reached,
         EXISTS(SELECT FROM ai_usage_request_pending WHERE user_id=$1 AND day=$2 AND calls>0) AS waiting`,
      [owner, day, limit],
    )).rows[0], { waiting: true });
  const queue = pending.get(env);
  if (queue && state?.waiting && state.subject) enqueueMerge(queue, owner, day, state.subject);
  return { limited: limit === 0 || state?.reached === true, busy: state?.waiting === true };
}

async function update(c: Client, row: Completion) {
  if (row.mergeRequests) return mergeRequests(c, row);
  // The timed-out increment was rolled back. Count only the fallback that
  // actually ran. A delayed completion must never recreate a deleted user.
  if (row.deferredInput !== undefined) {
    await c.query(
      `INSERT INTO ai_usage_daily AS d(user_id,day,kind,calls,input_bytes,output_bytes,elapsed_ms)
      SELECT u.id,$2::date,$3,1,$4,$5,$6 FROM users u WHERE u.id=$1
        AND u.supabase_id::text=current_setting('renote.bot_subject',true)
      ON CONFLICT (user_id,day,kind) DO UPDATE SET calls=d.calls+1,input_bytes=d.input_bytes+excluded.input_bytes,
        output_bytes=d.output_bytes+excluded.output_bytes,elapsed_ms=d.elapsed_ms+excluded.elapsed_ms`,
      [row.owner, row.day, row.kind, row.deferredInput, row.output, row.elapsed],
    );
    return;
  }
  await c.query(
    `UPDATE ai_usage_daily SET output_bytes=output_bytes+$4,elapsed_ms=elapsed_ms+$5
    WHERE user_id=$1 AND day=$2 AND kind=$3`,
    [row.owner, row.day, row.kind, row.output, row.elapsed],
  );
}

export async function finishUsage(c: Client, env: UsageEnv, meter: Meter | undefined, output: number) {
  if (!meter?.counter) return;
  const row = { ...meter.counter, output, elapsed: Math.max(0, Date.now() - meter.start) };
  const queue = pending.get(env);
  if (queue) queue.push(row);
  else await optional(c, () => update(c, row), undefined, row.deferredInput !== undefined);
}

// Count completed request inserts, authorized packs and rule checks even when
// their AI portion is skipped. Pure inference counters count dispatches only.
// The conflict predicate and increment use the same locked row.
export async function reserveUsage(
  c: Client,
  env: UsageEnv | undefined,
  owner: string,
  kind: UsageKind,
  input: number,
  options: { related?: boolean; start?: number; output?: number } = {},
): Promise<Meter | undefined> {
  if (env?.AI_USAGE_ENABLED !== "true") return;
  const { day, reset } = usageWindow();
  const start = options.start ?? Date.now();
  const cap = limits(env, owner);
  const soft = kind === "context" || kind === "request" || kind === "quality";
  const blocked = { limited: true, day, reset, start };
  if (!soft && cap[kind] === 0) return blocked;
  const meter = await optional<Meter>(
    c,
    async () => {
      const result = await c.query(
        `INSERT INTO ai_usage_daily AS d(user_id,day,kind,calls,input_bytes,output_bytes,elapsed_ms)
      VALUES ($1,$2,$3,1,$4,$5,$6)
      ON CONFLICT (user_id,day,kind) DO UPDATE SET calls=d.calls+1,input_bytes=d.input_bytes+excluded.input_bytes,
        output_bytes=d.output_bytes+excluded.output_bytes,elapsed_ms=d.elapsed_ms+excluded.elapsed_ms
      WHERE $7 OR d.calls<$8
      RETURNING calls,current_setting('renote.bot_subject',true) AS subject,
        ($9::boolean AND ($10::bigint=0 OR EXISTS(SELECT FROM ai_usage_daily a
          WHERE a.user_id=$1 AND a.day=$2 AND a.kind='request' AND a.calls>=$10))) AS requests_limited`,
        [
          owner,
          day,
          kind,
          input,
          options.output ?? 0,
          options.output === undefined ? 0 : Math.max(0, Date.now() - start),
          soft,
          cap[kind],
          !!options.related,
          cap.request,
        ],
      );
      const row = result.rows[0];
      if (!row) return blocked;
      // New requests are always saved. Their subsequent AI work sees the
      // updated count, so the sender sees the same warning on the last slot.
      const limited =
        row.requests_limited || (kind === "request" ? Number(row.calls) >= cap.request : Number(row.calls) > cap[kind]);
      return { limited, day, reset, start, counter: { owner, day, kind, subject: row.subject, reservedInput: input } };
    },
    { ...blocked, limited: false, busy: true },
  );
  if (meter && !meter.busy) {
    if (options.related || kind === "request") {
      const state = await requestState(c, env, owner, day, cap.request);
      meter.limited ||= state.limited;
      meter.busy = state.busy;
    }
    return meter;
  }
  // A lock timeout is not evidence of a limit. A plain snapshot read can
  // still see committed totals. With an absent table, keep the old service.
  const snapshot = await optional(
    c,
    async () =>
      (
        await c.query(
          `SELECT current_setting('renote.bot_subject',true) AS subject, EXISTS (
       SELECT FROM ai_usage_daily WHERE user_id=$1 AND day=$2
         AND ((kind=$3 AND calls>=$4) OR ($5 AND kind='request' AND calls>=$6))
     ) AS reached`,
          [owner, day, kind, cap[kind], !!options.related, cap.request],
        )
      ).rows[0],
    { busy: true },
  );
  const reached = cap[kind] === 0 || (!!options.related && cap.request === 0) || snapshot?.reached === true;
  if (!meter?.busy && !snapshot?.busy) return reached ? blocked : undefined;
  const fallback: Meter = { ...blocked, limited: reached, busy: true };
  if (soft && snapshot?.subject) {
    const row = { owner, subject: snapshot.subject, day, kind };
    if (kind === "request" && await deferRequest(c, env, row, input, options.output ?? 0, Math.max(0, Date.now() - start)))
      return fallback;
    fallback.counter = { ...row, deferredInput: input };
    if (options.output !== undefined) await finishUsage(c, env, fallback, options.output);
  }
  return fallback;
}

export function skipInference(meter?: Meter) {
  return !!(meter?.limited || meter?.busy);
}

export function limitNotice(meter?: Meter) {
  if (meter?.limited) return { usage_limited: true as const };
  return meter?.busy ? { usage_deferred: true as const } : {};
}

// While the daily row is locked the source, consent or connection can change.
// Null means the operation itself was rejected. Undefined means metering was
// unavailable, but the caller still has a freshly validated input.
export async function reserveChecked(
  c: Client,
  reserve: () => Promise<Meter | undefined>,
  current: () => Promise<boolean>,
): Promise<Meter | undefined | null> {
  await c.query("SAVEPOINT before_dispatch");
  const meter = await reserve();
  const valid = await current();
  if (!valid) await c.query("ROLLBACK TO SAVEPOINT before_dispatch");
  await c.query("RELEASE SAVEPOINT before_dispatch");
  return valid ? meter : null;
}

// The grant transaction has already committed. Undo only numerical increments
// made by this attempt, even if the client disconnected in the meantime. RLS
// still requires the same active owner. Never insert a row during compensation.
export async function cancelPackUsage(c: Client, pack?: Meter, embedding?: Meter) {
  const counters = [pack?.counter, embedding?.counter].filter((row): row is Counter => row?.reservedInput !== undefined);
  if (!counters.length) return;
  await c.query("BEGIN");
  try {
    await c.query("SET LOCAL statement_timeout='2s'; SET LOCAL renote.bot_request_actor='bot'");
    await c.query("SELECT set_config('renote.bot_subject',$1,true)", [counters[0].subject]);
    for (const row of counters) {
      await c.query(
        `UPDATE ai_usage_daily SET calls=calls-1,input_bytes=input_bytes-$4
         WHERE user_id=$1 AND day=$2 AND kind=$3 AND calls>0 AND input_bytes>=$4`,
        [row.owner, row.day, row.kind, row.reservedInput],
      );
    }
    await c.query("COMMIT");
  } catch (error) {
    await c.query("ROLLBACK");
    throw error;
  }
}

// Replays can finish pending work but never count the insertion again.
export async function replayNotice(c: Client, env: UsageEnv | undefined, owner: string) {
  if (env?.AI_USAGE_ENABLED !== "true") return {};
  const { day } = usageWindow();
  const state = await requestState(c, env, owner, day, limits(env, owner).request);
  return requestNotice({ ...state, day });
}

export function requestNotice(state?: Pick<Meter, "limited" | "busy" | "day">) {
  if (state?.limited) return { usage_limited: true as const, usage_day: state.day };
  return state?.busy ? { usage_deferred: true as const } : {};
}
