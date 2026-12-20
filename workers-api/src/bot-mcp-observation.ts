import { mcpEnabled, mcpReadsEnabled } from "./bot-controls.ts";
import type { Env } from "./types.ts";

export interface BotMcpObservation {
  requestId: string;
  connectionChecked: boolean;
}
const TRACE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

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
