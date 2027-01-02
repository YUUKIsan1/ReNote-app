import { authenticate } from "./auth.ts";
import type { Env } from "./types.ts";

// アクセス異常の自動検知と通知（無料枠: Workers KV + 既存の */5 cron + Slack incoming webhook）。
//
// 設計（KV の無料枠は書き込みが少ないため、リクエストごとには書かない）:
// - 各 isolate のメモリで 5 分窓ごとに数える。
// - 401/403・429 は、しきい値の 10% ごとに差分を別キーで書く。同じ瞬間の増加は 1 回にまとめる。
//   成功したキーは上書きしない。失敗した書き込みは成功扱いせず、最新件数でやり直す。
// - 書き込みは UTC 日あたり既定 900 回（SECURITY_ALERT_DAILY_PUTS。通知キーの余裕を含む）で止める。
//   共有カウンタの読み書きは使わない。件数キーの前に、これから書く回数を含む書記を別キーで予約する。
//   isolate がそこで終わっても、予約した回数は日次の枠に残る。各 isolate は、次の窓でも自分だけと分かるまで上限の 1/8 だけ使う。
//   書記が拒否されたとき、または枠を使い切ったときは sec:degraded:日付 を1回書き、件数は足さない。
//   cron はその日付の通常通知を止める。枠の通知は送信に成功してから記録し、失敗は次の cron で送る。翌日の窓は止めない。
//   無料枠の 1,000 回/日で無言に落ちない。
// - ID のたどりは、isolate 内でしきい値に達したときに 1 回だけ書く。401/403 は cf-connecting-ip だけ。
//   利用者単位は検証済み session の subject だけ（未検証 JWT の sub では分けない）。
// - cron は `sec:` を1回だけ列挙し、保持期間内の窓を古い順に集計する。空の窓ごとに list しない。
//   送信に成功した窓だけ印を付けるので、失敗や KV の遅延は次の cron で拾う。
// - 同じ種類の通知は既定 1 時間に 1 回まで。
// - Webhook URL・IP・トークン・subject の生値はログにも Slack にも出さない（IP / subject は SHA-256 の先頭 12 桁）。
//
// 本番の KV は wrangler.jsonc の env.production.kv_namespaces。secret は `wrangler secret put … --env production`。
// 401 の試験で下げるのは SECURITY_ALERT_AUTH_FAILURES_PER_5M（429 側を下げても 401 は通知されない）。

export const WINDOW_MS = 5 * 60 * 1000;
const KEY_TTL_SECONDS = 2 * 60 * 60;
const RETRY_DELAY_MS = 1000;
const MAX_FLUSH_ATTEMPTS = 8;
const MAX_TRACKED_ACTORS = 2000;
const MAX_IDS_PER_ACTOR = 200;
const LOOKBACK_WINDOWS = Math.floor((KEY_TTL_SECONDS * 1000) / WINDOW_MS);
const PUT_ACCOUNT_TTL_SECONDS = 36 * 60 * 60;
const CONTROL_RESERVE = 4;
const MAX_ASSUMED_ISOLATES = 8;
export const DEFAULT_DAILY_PUTS = 900;

export type SecurityAlertKind = "auth_failures" | "rate_limited" | "id_walk" | "write_budget";

export interface KVNamespaceLike {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
  list(options: { prefix: string; cursor?: string; limit?: number }): Promise<{
    keys: { name: string }[];
    list_complete: boolean;
    cursor?: string;
  }>;
}

export type SecurityThresholds = {
  authFailuresPerWindow: number;
  rateLimitedPerWindow: number;
  idWalkDistinctPerWindow: number;
  dedupeSeconds: number;
};

export const DEFAULT_THRESHOLDS: SecurityThresholds = {
  authFailuresPerWindow: 200,
  rateLimitedPerWindow: 50,
  idWalkDistinctPerWindow: 30,
  dedupeSeconds: 3600,
};

function positiveInt(value: string | undefined, fallback: number): number {
  if (value == null || value.trim() === "") return fallback;
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : fallback;
}

export function thresholdsFrom(env: Env): SecurityThresholds {
  return {
    authFailuresPerWindow: positiveInt(env.SECURITY_ALERT_AUTH_FAILURES_PER_5M, DEFAULT_THRESHOLDS.authFailuresPerWindow),
    rateLimitedPerWindow: positiveInt(env.SECURITY_ALERT_RATE_LIMITED_PER_5M, DEFAULT_THRESHOLDS.rateLimitedPerWindow),
    idWalkDistinctPerWindow: positiveInt(env.SECURITY_ALERT_ID_WALK_DISTINCT_PER_5M, DEFAULT_THRESHOLDS.idWalkDistinctPerWindow),
    dedupeSeconds: positiveInt(env.SECURITY_ALERT_DEDUPE_SECONDS, DEFAULT_THRESHOLDS.dedupeSeconds),
  };
}

export function windowOf(timeMs: number): number {
  return Math.floor(timeMs / WINDOW_MS);
}

export function dailyPutLimit(env: Env): number {
  return positiveInt(env.SECURITY_ALERT_DAILY_PUTS, DEFAULT_DAILY_PUTS);
}

function dayOf(timeMs: number): string {
  return new Date(timeMs).toISOString().slice(0, 10);
}

type PutLedger = {
  day: string;
  isolateId: string | null;
  local: number;
  reserved: number;
  pendingData: number;
  reservations: number;
  remoteOthers: number;
  peers: number;
  windowsChecked: number;
  lastRefreshWindow: number | null;
  rosterWritten: boolean;
  rosterReserved: boolean;
  degraded: boolean;
  warned: boolean;
  marked: boolean;
  accountingBlocked: boolean;
};

const putLedgers = new WeakMap<object, PutLedger>();

function ledgerFor(kv: object, timeMs: number): PutLedger {
  const day = dayOf(timeMs);
  const existing = putLedgers.get(kv);
  if (existing && existing.day === day) return existing;
  const created: PutLedger = {
    day,
    isolateId: null,
    local: 0,
    reserved: 0,
    pendingData: 0,
    reservations: 0,
    remoteOthers: 0,
    peers: 0,
    windowsChecked: 0,
    lastRefreshWindow: null,
    rosterWritten: false,
    rosterReserved: false,
    degraded: false,
    warned: false,
    marked: false,
    accountingBlocked: false,
  };
  putLedgers.set(kv, created);
  return created;
}

function dataCeiling(limit: number): number {
  return Math.max(1, limit - CONTROL_RESERVE);
}

// 2 つ目の窓でも自分だけなら、その isolate がデータ枠を使う。それまでは 1/8。
// 他の isolate の書記が見えていれば、残りの 1/8 までに縮める。
function capFor(ledger: PutLedger, limit: number): number {
  const ceiling = dataCeiling(limit);
  const share = Math.max(1, Math.floor(ceiling / MAX_ASSUMED_ISOLATES));
  if (ledger.windowsChecked >= 2 && ledger.peers <= 1) return ceiling;
  if (ledger.remoteOthers <= 0) return share;
  const remaining = Math.max(0, ceiling - ledger.remoteOthers);
  return Math.min(share, Math.floor(remaining / MAX_ASSUMED_ISOLATES));
}

async function markDegraded(kv: KVNamespaceLike, ledger: PutLedger, limit: number): Promise<void> {
  ledger.degraded = true;
  if (!ledger.warned) {
    ledger.warned = true;
    console.warn("[security alert] daily kv write budget reached", { day: ledger.day });
  }
  if (ledger.marked) return;
  const key = `sec:degraded:${ledger.day}`;
  if (await kv.get(key)) {
    ledger.marked = true;
    return;
  }
  if (ledger.local + ledger.remoteOthers >= limit) {
    ledger.marked = true;
    return;
  }
  try {
    await kv.put(key, "1", { expirationTtl: PUT_ACCOUNT_TTL_SECONDS });
    ledger.local += 1;
    ledger.marked = true;
  } catch {
    ledger.marked = true;
  }
}

async function refreshBudget(kv: KVNamespaceLike, ledger: PutLedger, window: number): Promise<void> {
  if (ledger.lastRefreshWindow === window) return;
  const due = ledger.windowsChecked < 2
    || ledger.lastRefreshWindow == null
    || window - ledger.lastRefreshWindow >= 10;
  if (!due) return;
  const roster = await listAll(kv, `sec:roster:${ledger.day}:`);
  ledger.peers = Math.max(ledger.peers, roster.length, 1);
  let remote = 0;
  const own = ledger.isolateId ? `sec:puts:${ledger.day}:${ledger.isolateId}:` : null;
  for (const name of await listAll(kv, `sec:puts:${ledger.day}:`)) {
    if (own && name.startsWith(own)) continue;
    remote += Number(await kv.get(name)) || 0;
  }
  ledger.remoteOthers = Math.max(ledger.remoteOthers, remote);
  ledger.windowsChecked += 1;
  ledger.lastRefreshWindow = window;
}

// 件数キーの前に、そのキーと書記自身を含む回数を予約する。拒否されたら件数は書かない。
async function ensureBudget(
  kv: KVNamespaceLike, ledger: PutLedger, window: number, limit: number, isolateId: string, dataPuts: number,
): Promise<"ok" | "stop" | "retry"> {
  if (ledger.degraded || ledger.accountingBlocked) return "stop";
  if (ledger.isolateId == null) ledger.isolateId = isolateId;
  await refreshBudget(kv, ledger, window);
  if (ledger.degraded || ledger.accountingBlocked) return "stop";
  if (ledger.rosterReserved && !ledger.rosterWritten) {
    try {
      await kv.put(`sec:roster:${ledger.day}:${ledger.isolateId}`, "1", { expirationTtl: PUT_ACCOUNT_TTL_SECONDS });
      ledger.local += 1;
      ledger.rosterWritten = true;
      ledger.rosterReserved = false;
    } catch {
      return "retry";
    }
  }
  const uncovered = Math.max(0, dataPuts - ledger.pendingData);
  if (uncovered === 0) return "ok";
  const rosterExtra = ledger.rosterWritten || ledger.rosterReserved ? 0 : 1;
  const planned = rosterExtra + 1 + uncovered;
  if (ledger.reserved + planned > capFor(ledger, limit)) {
    await markDegraded(kv, ledger, limit);
    return "stop";
  }
  try {
    await kv.put(
      `sec:puts:${ledger.day}:${ledger.isolateId}:${ledger.reservations}`,
      String(planned),
      { expirationTtl: PUT_ACCOUNT_TTL_SECONDS },
    );
  } catch {
    ledger.accountingBlocked = true;
    await markDegraded(kv, ledger, limit);
    return "stop";
  }
  ledger.local += 1;
  ledger.reserved += planned;
  ledger.reservations += 1;
  ledger.pendingData += uncovered;
  if (rosterExtra === 1) ledger.rosterReserved = true;
  if (ledger.rosterReserved && !ledger.rosterWritten) {
    try {
      await kv.put(`sec:roster:${ledger.day}:${ledger.isolateId}`, "1", { expirationTtl: PUT_ACCOUNT_TTL_SECONDS });
      ledger.local += 1;
      ledger.rosterWritten = true;
      ledger.rosterReserved = false;
    } catch {
      return "retry";
    }
  }
  return "ok";
}

async function tryPut(
  kv: KVNamespaceLike, timeMs: number, limit: number, isolateId: string, key: string, value: string, ttl: number, purpose: "data" | "control",
): Promise<"ok" | "stop" | "retry"> {
  const ledger = ledgerFor(kv, timeMs);
  if (purpose === "control") {
    if (ledger.local + ledger.remoteOthers + 1 > limit) return "stop";
    try {
      await kv.put(key, value, { expirationTtl: ttl });
      ledger.local += 1;
      return "ok";
    } catch {
      return "retry";
    }
  }
  const ready = await ensureBudget(kv, ledger, windowOf(timeMs), limit, isolateId, 1);
  if (ready !== "ok") return ready;
  try {
    await kv.put(key, value, { expirationTtl: ttl });
    ledger.local += 1;
    ledger.pendingData = Math.max(0, ledger.pendingData - 1);
    return "ok";
  } catch {
    return "retry";
  }
}

export async function shortHash(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].slice(0, 6).map((b) => b.toString(16).padStart(2, "0")).join("");
}

// 401/403 は信頼できる接続 IP だけ。利用者単位は検証済み subject だけ。未検証 JWT の sub では分けない。
export async function actorKeyFor(request: Request, verifiedSubject?: string | null): Promise<string> {
  if (verifiedSubject) return `u:${await shortHash(`sub:${verifiedSubject}`)}`;
  const ip = request.headers.get("cf-connecting-ip")?.trim() || "unknown";
  return `ip:${await shortHash(`ip:${ip}`)}`;
}

export async function actorForObservation(
  request: Request,
  status: number,
  env: Env,
  authenticateImpl: typeof authenticate = authenticate,
): Promise<string> {
  if (status === 401 || status === 403) return actorKeyFor(request, null);
  let subject: string | null = null;
  if (request.headers.has("authorization")) {
    try { subject = (await authenticateImpl(request, env)).subject; } catch { subject = null; }
  }
  return actorKeyFor(request, subject);
}

// パス中の数値 ID / UUID（ID のたどり判定用）。値そのものは保存せずハッシュの元にだけ使う。
const ID_SEGMENT = /^(?:\d{1,19}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

export function idTargetOf(pathname: string): string | null {
  if (!pathname.startsWith("/api/v1/") || pathname.startsWith("/api/v1/events/") || pathname.startsWith("/api/v1/public/shares/")) return null;
  const parts = pathname.split("/").filter(Boolean);
  for (let i = 2; i < parts.length; i += 1) {
    if (ID_SEGMENT.test(parts[i])) return `${parts[i - 1]}/${parts[i].toLowerCase()}`;
  }
  return null;
}

type CountKind = "auth_failures" | "rate_limited";

type IsolateState = {
  window: number;
  counts: Record<CountKind, number>;
  persisted: Record<CountKind, number>;
  actors: Map<string, Set<string>>;
  reportedActors: Set<string>;
  flush: Promise<void> | null;
};

function thresholdFor(kind: CountKind, thresholds: SecurityThresholds): number {
  return kind === "auth_failures" ? thresholds.authFailuresPerWindow : thresholds.rateLimitedPerWindow;
}

function countNeedsFlush(kind: CountKind, s: IsolateState, thresholds: SecurityThresholds): boolean {
  const threshold = thresholdFor(kind, thresholds);
  if (s.persisted[kind] >= threshold || s.counts[kind] <= s.persisted[kind]) return false;
  const step = Math.max(1, Math.ceil(threshold / 10));
  return s.counts[kind] >= threshold || Math.floor(s.counts[kind] / step) > Math.floor(s.persisted[kind] / step);
}

export function createSecurityMonitor(options: {
  isolateId?: string;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  authenticateImpl?: typeof authenticate;
} = {}) {
  const isolateId = options.isolateId ?? crypto.randomUUID().slice(0, 8);
  const now = options.now ?? (() => Date.now());
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const authenticateImpl = options.authenticateImpl ?? authenticate;
  let state: IsolateState | null = null;

  function current(window: number): IsolateState {
    if (!state || state.window !== window) {
      state = {
        window,
        counts: { auth_failures: 0, rate_limited: 0 },
        persisted: { auth_failures: 0, rate_limited: 0 },
        actors: new Map(),
        reportedActors: new Set(),
        flush: null,
      };
    }
    return state;
  }

  function walksDue(s: IsolateState, thresholds: SecurityThresholds): boolean {
    for (const [actor, ids] of s.actors) {
      if (!s.reportedActors.has(actor) && ids.size >= thresholds.idWalkDistinctPerWindow) return true;
    }
    return false;
  }

  function scheduleFlush(kv: KVNamespaceLike, thresholds: SecurityThresholds, env: Env, s: IsolateState): Promise<void> {
    if (s.flush) return s.flush;
    const pending = (async () => {
      // 同じ瞬間の呼び出しを先にメモリへ足してから、1 回だけ書く。
      await sleep(0);
      const limit = dailyPutLimit(env);
      const due = () => countNeedsFlush("auth_failures", s, thresholds) || countNeedsFlush("rate_limited", s, thresholds) || walksDue(s, thresholds);
      let failures = 0;
      let stopped = false;
      // 失敗だけ回数を数える。put 待ちのあいだに増えた分は、成功のたびに同じ flush で書き切る。
      while (!stopped && failures < MAX_FLUSH_ATTEMPTS && due()) {
        let progressed = false;
        let failedThisRound = false;
        for (const kind of ["auth_failures", "rate_limited"] as const) {
          if (!countNeedsFlush(kind, s, thresholds)) continue;
          const target = s.counts[kind];
          const already = s.persisted[kind];
          const delta = target - already;
          if (delta <= 0) continue;
          // 同じキーの上書きは毎秒 1 回まで。追加分は別キーにして、集計側で足す。
          const base = `sec:${s.window}:${kind}:${isolateId}`;
          const key = already === 0 ? base : `${base}:${already}`;
          const result = await tryPut(kv, now(), limit, isolateId, key, String(delta), KEY_TTL_SECONDS, "data");
          if (result === "ok") {
            s.persisted[kind] = target;
            progressed = true;
          } else if (result === "stop") {
            stopped = true;
            break;
          } else {
            failures += 1;
            failedThisRound = true;
            await sleep(RETRY_DELAY_MS);
            if (failures >= MAX_FLUSH_ATTEMPTS) break;
          }
        }
        if (stopped || failures >= MAX_FLUSH_ATTEMPTS) break;
        for (const [actor, ids] of [...s.actors]) {
          if (s.reportedActors.has(actor) || ids.size < thresholds.idWalkDistinctPerWindow) continue;
          const result = await tryPut(kv, now(), limit, isolateId, `sec:${s.window}:id_walk:${actor}`, String(ids.size), KEY_TTL_SECONDS, "data");
          if (result === "ok") {
            s.reportedActors.add(actor);
            progressed = true;
          } else if (result === "stop") {
            stopped = true;
            break;
          } else {
            failures += 1;
            failedThisRound = true;
            await sleep(RETRY_DELAY_MS);
            if (failures >= MAX_FLUSH_ATTEMPTS) break;
          }
        }
        if (!progressed && !failedThisRound) break;
      }
    })().finally(() => {
      if (s.flush === pending) s.flush = null;
    });
    s.flush = pending;
    return pending;
  }

  async function record(request: Request, status: number, env: Env): Promise<void> {
    const kv = env.SECURITY_MONITOR_KV;
    if (!kv) return;
    const thresholds = thresholdsFrom(env);
    const window = windowOf(now());
    const s = current(window);

    const kind = status === 401 || status === 403 ? "auth_failures" : status === 429 ? "rate_limited" : null;
    if (kind) s.counts[kind] += 1;

    const target = idTargetOf(new URL(request.url).pathname);
    if (target) {
      const actor = await actorForObservation(request, status, env, authenticateImpl);
      let ids = s.actors.get(actor);
      if (!ids && s.actors.size < MAX_TRACKED_ACTORS) {
        ids = new Set();
        s.actors.set(actor, ids);
      }
      if (ids && ids.size < MAX_IDS_PER_ACTOR) ids.add(await shortHash(target));
    }

    const due = (kind && countNeedsFlush(kind, s, thresholds)) || walksDue(s, thresholds);
    if (due) await scheduleFlush(kv, thresholds, env, s);
  }

  return { record, isolateId, _state: () => state };
}

// Workers forbids random generation at module scope. Keep the instance isolate-local,
// but create it inside the first observation's request context.
let defaultMonitor: ReturnType<typeof createSecurityMonitor> | undefined;

// fetch 経路から呼ぶ。失敗しても API 応答には影響させない。
export function recordSecurityObservation(
  request: Request, status: number, env: Env, ctx?: { waitUntil(promise: Promise<unknown>): void },
): void {
  if (!env.SECURITY_MONITOR_KV) return;
  const task = (async () => {
    const monitor = defaultMonitor ??= createSecurityMonitor();
    await monitor.record(request, status, env);
  })().catch(() => {
    console.error("[security monitor] record failed");
  });
  if (ctx) ctx.waitUntil(task);
}

export type WindowSummary = {
  window: number;
  auth_failures: number;
  rate_limited: number;
  id_walk_actors: { actor: string; distinct: number }[];
};

async function listAll(kv: KVNamespaceLike, prefix: string): Promise<string[]> {
  const names: string[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 20; page += 1) {
    const result = await kv.list({ prefix, cursor, limit: 1000 });
    names.push(...result.keys.map((k) => k.name));
    if (result.list_complete || !result.cursor) break;
    cursor = result.cursor;
  }
  return names;
}

function blankSummary(window: number): WindowSummary {
  return { window, auth_failures: 0, rate_limited: 0, id_walk_actors: [] };
}

function addCountKey(summary: WindowSummary, name: string, value: number) {
  const parts = name.split(":");
  const kind = parts[2];
  if (kind === "auth_failures") summary.auth_failures += value;
  else if (kind === "rate_limited") summary.rate_limited += value;
  else if (kind === "id_walk" && parts[3]) {
    summary.id_walk_actors.push({ actor: `${parts[3]}:${parts[4] ?? ""}`.replace(/:$/, ""), distinct: value });
  }
}

async function summaryFromNames(kv: KVNamespaceLike, window: number, names: string[]): Promise<WindowSummary> {
  const summary = blankSummary(window);
  for (const name of names) addCountKey(summary, name, Number(await kv.get(name)) || 0);
  summary.id_walk_actors.sort((a, b) => b.distinct - a.distinct);
  return summary;
}

export async function summarizeWindow(kv: KVNamespaceLike, window: number): Promise<WindowSummary> {
  return summaryFromNames(kv, window, await listAll(kv, `sec:${window}:`));
}

export type SecurityAlert = { kind: SecurityAlertKind; text: string };

export function alertsFor(summary: WindowSummary, thresholds: SecurityThresholds): SecurityAlert[] {
  const start = new Date(summary.window * WINDOW_MS).toISOString();
  const alerts: SecurityAlert[] = [];
  if (summary.auth_failures >= thresholds.authFailuresPerWindow) {
    alerts.push({ kind: "auth_failures", text: `401/403 が ${summary.auth_failures} 件（しきい値 ${thresholds.authFailuresPerWindow} / 5分、窓 ${start}）` });
  }
  if (summary.rate_limited >= thresholds.rateLimitedPerWindow) {
    alerts.push({ kind: "rate_limited", text: `429 が ${summary.rate_limited} 件（しきい値 ${thresholds.rateLimitedPerWindow} / 5分、窓 ${start}）` });
  }
  const walkers = summary.id_walk_actors.filter((a) => a.distinct >= thresholds.idWalkDistinctPerWindow);
  if (walkers.length) {
    const top = walkers.slice(0, 5).map((a) => `${a.actor}（${a.distinct} 件）`).join("、");
    alerts.push({ kind: "id_walk", text: `ID の大量たどり: ${walkers.length} 主体（しきい値 ${thresholds.idWalkDistinctPerWindow} 件 / 5分、窓 ${start}）。上位: ${top}` });
  }
  return alerts;
}

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export async function runSecurityAlerts(
  env: Env, scheduledTime: number, fetchImpl: FetchLike = (input, init) => fetch(input, init),
): Promise<{ status: "skipped_no_kv" | "ok"; sent: SecurityAlertKind[]; suppressed: SecurityAlertKind[]; skipped_no_webhook: boolean }> {
  const kv = env.SECURITY_MONITOR_KV;
  if (!kv) return { status: "skipped_no_kv", sent: [], suppressed: [], skipped_no_webhook: false };
  const thresholds = thresholdsFrom(env);
  const newestComplete = windowOf(scheduledTime) - 1;
  const oldest = newestComplete - LOOKBACK_WINDOWS + 1;
  const webhook = env.SECURITY_ALERT_SLACK_WEBHOOK_URL?.trim();
  const sent: SecurityAlertKind[] = [];
  const suppressed: SecurityAlertKind[] = [];
  let skippedNoWebhook = false;
  const deduped = new Set<string>();
  const alreadySent = new Set<string>();
  const keysByWindow = new Map<number, string[]>();
  const degradedDays = new Set<string>();
  for (const name of await listAll(kv, "sec:")) {
    const parts = name.split(":");
    if (parts[1] === "degraded" && parts[2]) {
      degradedDays.add(parts[2]);
      continue;
    }
    if (parts[1] === "dedupe" && parts[2]) {
      deduped.add(parts[2]);
      continue;
    }
    if (parts[1] === "sent") {
      const window = Number(parts[2]);
      if (parts[3] && Number.isInteger(window) && window >= oldest && window <= newestComplete) alreadySent.add(`${window}:${parts[3]}`);
      continue;
    }
    const window = Number(parts[1]);
    if (!Number.isInteger(window) || window < oldest || window > newestComplete || !parts[2]) continue;
    const bucket = keysByWindow.get(window);
    if (bucket) bucket.push(name);
    else keysByWindow.set(window, [name]);
  }
  const windows = [...keysByWindow.keys()].sort((a, b) => a - b);
  for (const window of windows) {
    const summary = await summaryFromNames(kv, window, keysByWindow.get(window) ?? []);
    for (const alert of alertsFor(summary, thresholds)) {
      const sentKey = `sec:sent:${window}:${alert.kind}`;
      const dedupeKey = `sec:dedupe:${alert.kind}`;
      if (alreadySent.has(`${window}:${alert.kind}`) || deduped.has(alert.kind) || degradedDays.has(dayOf(window * WINDOW_MS))) {
        suppressed.push(alert.kind);
        continue;
      }
      if (!webhook) {
        skippedNoWebhook = true;
        console.warn("[security alert] webhook not configured; alert not sent", { kind: alert.kind });
        continue;
      }
      let response: Response;
      try {
        response = await fetchImpl(webhook, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ text: `:rotating_light: ReNote セキュリティ検知（Workers）\n${alert.text}` }),
          signal: AbortSignal.timeout(10_000),
        });
      } catch {
        console.error("[security alert] delivery failed", { kind: alert.kind });
        continue;
      }
      if (!response.ok) {
        console.error("[security alert] delivery failed", { kind: alert.kind, status: response.status });
        continue;
      }
      const limit = dailyPutLimit(env);
      const sentWrote = await tryPut(kv, scheduledTime, limit, "cron", sentKey, "1", KEY_TTL_SECONDS, "control");
      const dedupeWrote = sentWrote === "ok"
        ? await tryPut(kv, scheduledTime, limit, "cron", dedupeKey, "1", Math.max(60, thresholds.dedupeSeconds), "control")
        : "stop";
      if (sentWrote !== "ok" || dedupeWrote !== "ok") continue;
      alreadySent.add(`${window}:${alert.kind}`);
      deduped.add(alert.kind);
      sent.push(alert.kind);
    }
  }
  const newestDay = dayOf(newestComplete * WINDOW_MS);
  const degradedDay = degradedDays.has(dayOf(scheduledTime)) ? dayOf(scheduledTime) : degradedDays.has(newestDay) ? newestDay : null;
  if (degradedDay && !deduped.has("write_budget") && !alreadySent.has(`${newestComplete}:write_budget`)) {
    const limit = dailyPutLimit(env);
    const text = `KVの日次書き込み上限に達したため、新しい件数の保存を止めています（${degradedDay}）`;
    if (!webhook) {
      skippedNoWebhook = true;
      console.warn("[security alert] webhook not configured; alert not sent", { kind: "write_budget" });
    } else {
      let response: Response | null = null;
      try {
        response = await fetchImpl(webhook, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ text: `:rotating_light: ReNote セキュリティ検知（Workers）\n${text}` }),
          signal: AbortSignal.timeout(10_000),
        });
      } catch {
        console.error("[security alert] delivery failed", { kind: "write_budget" });
      }
      if (!response?.ok) {
        if (response) console.error("[security alert] delivery failed", { kind: "write_budget", status: response.status });
      } else {
        const sentKey = `sec:sent:${newestComplete}:write_budget`;
        const dedupeKey = "sec:dedupe:write_budget";
        const sentWrote = await tryPut(kv, scheduledTime, limit, "cron", sentKey, "1", KEY_TTL_SECONDS, "control");
        const dedupeWrote = sentWrote === "ok"
          ? await tryPut(kv, scheduledTime, limit, "cron", dedupeKey, "1", Math.max(60, thresholds.dedupeSeconds), "control")
          : "stop";
        if (sentWrote === "ok" && dedupeWrote === "ok") {
          deduped.add("write_budget");
          sent.push("write_budget");
        }
      }
    }
  }
  return { status: "ok", sent, suppressed, skipped_no_webhook: skippedNoWebhook };
}

export function scheduleSecurityAlerts(
  controller: { scheduledTime: number }, env: Env, ctx: { waitUntil(promise: Promise<unknown>): void },
): void {
  if (!env.SECURITY_MONITOR_KV) return;
  ctx.waitUntil(runSecurityAlerts(env, controller.scheduledTime).catch(() => {
    console.error("[security alert] run failed");
  }));
}
