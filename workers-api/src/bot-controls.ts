import type { Env } from "./types.ts";
/** Opt in explicitly. Management/revocation stays available while the data plane is stopped. */
export const mcpEnabled = (env: Pick<Env, "MCP_ENABLED">): boolean => env.MCP_ENABLED === "true";
export const mcpReadsEnabled = (env: Pick<Env, "MCP_ENABLED" | "MCP_READ_ENABLED">): boolean =>
  mcpEnabled(env) && env.MCP_READ_ENABLED === "true";
export function botWritesEnabled(
  env: Pick<Env, "MCP_ENABLED" | "MCP_WRITE_ENABLED" | "MCP_AUDIT_POLICY_APPROVED" | "MCP_RATE_WRITE">,
): boolean {
  return mcpEnabled(env) && env.MCP_WRITE_ENABLED === "true" &&
    env.MCP_AUDIT_POLICY_APPROVED === "true" && !!env.MCP_RATE_WRITE;
}
/** Separate from the four existing scopes. Unset or any value other than "true" stays off. */
export const mcpBotRequestsEnabled = (
  env: Pick<Env, "MCP_ENABLED" | "MCP_BOT_REQUESTS_ENABLED">,
): boolean => mcpEnabled(env) && env.MCP_BOT_REQUESTS_ENABLED === "true";

/** Document bodies require their own opt-in and consent in addition to the read plane. */
export const mcpDocumentReadsEnabled = (env: Pick<Env, "MCP_ENABLED" | "MCP_READ_ENABLED" | "MCP_DOCUMENT_READ_ENABLED">): boolean =>
  mcpReadsEnabled(env) && env.MCP_DOCUMENT_READ_ENABLED === "true";

/** Opt in only after the context pack SQL is installed. */
export const contextPacksEnabled = (env: Env): boolean =>
  mcpDocumentReadsEnabled(env) && env.MCP_CONTEXT_PACK_ENABLED === "true";

/** Sending requests is a separately consented write, never an upgrade of request reads. */
export const mcpBotRequestCreateEnabled = (env: Env): boolean =>
  mcpBotRequestsEnabled(env) && mcpReadsEnabled(env) && botWritesEnabled(env) && env.BOT_REQUEST_ASSIGNEES_ENABLED === "true" &&
  env.BOT_REQUEST_MUSE_ENABLED === "true" && env.MCP_BOT_REQUEST_CREATE_ENABLED === "true";

/** append-only sheet rows / Document sections. Requires the write plane and its own explicit opt-in. */
export const mcpDocumentAppendEnabled = (
  env: Pick<Env, "MCP_ENABLED" | "MCP_WRITE_ENABLED" | "MCP_AUDIT_POLICY_APPROVED" | "MCP_RATE_WRITE" | "MCP_DOCUMENT_APPEND_ENABLED">,
): boolean => botWritesEnabled(env) && env.MCP_DOCUMENT_APPEND_ENABLED === "true";
