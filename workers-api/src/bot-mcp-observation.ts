import { mcpEnabled, mcpReadsEnabled } from "./bot-controls.ts";
import type { Env } from "./types.ts";

export interface BotMcpObservation {
  requestId: string;
  connectionChecked: boolean;
}
const TRACE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

type Stage = "ip" | "auth" | "read_limit" | "body" | "connect" | "begin" | "lock" | "grant"
  | "handler" | "anchor" | "lookup_and_counts" | "rank" | "scoped" | "fresh_read" | "fresh_compare"
  | "recover" | "retry_wait" | "retry_check" | "retry_lookup" | "receipt" | "serialize" | "commit" | "rollback" | "close";

export function measured<T>(timing: ContextPackTiming | undefined, stage: Stage, work: Promise<T>): Promise<T> {
  return timing ? timing.measure(stage, work) : work;
}

// Per-request milestones. Intervals are disjoint, including when responses
// arrive back-to-back on one connection. Never pass SQL, arguments or errors.
export class ContextPackTiming {
  private readonly start = performance.now();
  private last = this.start;
  private readonly fields: Record<string,number> = {};
  private readonly pending = new Set<Stage>();
  enabled = false;
  resolved = false;

  mark(stage: Stage) {
    const now = performance.now();
    const key = stage + "_ms";
    this.fields[key] = (this.fields[key] ?? 0) + Math.max(0, Math.round(now - this.last));
    this.last = now;
  }

  async measure<T>(stage: Stage, work: Promise<T>) {
    this.pending.add(stage);
    try { return await work; }
    finally {
      this.pending.delete(stage);
      this.mark(stage);
    }
  }

  // Pipelined replies may arrive in one network packet. Measure elapsed
  // time inside the lock statement too, without an additional round trip.
  lockSql(ms: unknown) {
    if (typeof ms === "number" && Number.isSafeInteger(ms) && ms >= 0) this.fields.lock_sql_ms = ms;
  }

  // These two durations overlap. Only lookup_and_counts_ms contributes
  // to the sequence of milestones above.
  async parallel<T>(stage: "lookup" | "counts", work: () => Promise<T>) {
    const start = performance.now();
    try { return await work(); }
    finally { this.fields[stage + "_ms"] = Math.max(0, Math.round(performance.now()-start)); }
  }

  finish(response: Response) {
    if (!this.enabled) return;
    try {
      const [pending] = this.pending;
      if (pending) this.mark(pending);
      const now = performance.now();
      console.info(JSON.stringify({
        event: "context_pack_timing",
        outcome: response.status === 504 ? "timeout" : response.ok && this.resolved ? "ok" : "failed",
        ...this.fields, remainder_ms: Math.max(0,Math.round(now-this.last)), total_ms: Math.max(0,Math.round(now-this.start)),
      }));
    } catch { /* Timing is never required for delivery. */ }
  }
}

export function startBotMcpObservation(env: Env): BotMcpObservation | undefined {
  try {
    if (env.MCP_DIAGNOSTICS_ENABLED === "true") {
      const observation = { requestId: crypto.randomUUID(), connectionChecked: false };
      try {
        console.info(JSON.stringify({
          event: "bot.mcp", action: "request_received", request_id: observation.requestId,
          mcp_enabled: mcpEnabled(env), read_enabled: mcpReadsEnabled(env),
        }));
      } catch { /* Keep the observation even if the initial delivery fails. */ }
      return observation;
    }
  } catch { /* Diagnostics must not change authorization or its outcome. */ }
}

/** Fixed completion fields only: never accept request/body/error/account data. */
export function recordBotMcpObservation(
  env: Env,
  observation: BotMcpObservation | undefined,
  response: Response,
): void {
  try {
    if (!observation || env.MCP_DIAGNOSTICS_ENABLED !== "true"
      || !TRACE.test(observation.requestId)
      || !Number.isInteger(response.status) || response.status < 200 || response.status >= 600) return;
    response.headers.set("x-request-id", observation.requestId);
    console.info(JSON.stringify({
      event: "bot.mcp", action: "request_completed",
      request_id: observation.requestId,
      http_status: response.status,
      mcp_enabled: mcpEnabled(env), read_enabled: mcpReadsEnabled(env),
      connection_check: observation.connectionChecked ? "passed" : "not_observed",
    }));
  } catch { /* Header/log delivery failure must not change the response. */ }
}
