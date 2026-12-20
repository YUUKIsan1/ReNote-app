import { AuthenticationError } from "./auth.ts";
import { ConsentError } from "./bot-consent.ts";
import { BotPasskeyError } from "./bot-passkey-auth.ts";

const STAGES = ["account_check", "passkey_verification", "authorization", "connection_save", "unknown"] as const;
const REASONS = ["scope_schema", "db_permissions", "db_constraint", "db_timeout", "db_connection", "unavailable"] as const;
type Stage = typeof STAGES[number];
type Reason = typeof REASONS[number];

class ConsentProcessingError extends Error {
  readonly stage: Stage;
  readonly reason: Reason;
  constructor(stage: Stage, reason: Reason) {
    super("Consent processing unavailable");
    this.stage = stage;
    this.reason = reason;
  }
}
function reasonFor(error: unknown): Reason {
  try {
    if (!error || typeof error !== "object") return "unavailable";
    const raw = error as { code?: unknown; constraint?: unknown; message?: unknown };
    if (raw.code === "23514" && raw.constraint === "bot_connections_scopes_check") return "scope_schema";
    if (raw.code === "42501") return "db_permissions";
    if (["23514", "23503", "23505", "23502"].some(code => code === raw.code)) return "db_constraint";
    if (["57014", "55P03"].some(code => code === raw.code) ||
      raw.message === "Query read timeout" || raw.message === "timeout exceeded when trying to connect") return "db_timeout";
    if (["08000", "08001", "08003", "08004", "08006", "08007", "08P01", "ETIMEDOUT", "ECONNRESET", "ECONNREFUSED"].some(code => code === raw.code)) return "db_connection";
  } catch { /* A diagnostic must not replace the original failure. */ }
  return "unavailable";
}
/** Keep existing rejection semantics and never retain arbitrary error text/cause. */
export async function withConsentStage<T>(stage: Stage, operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    if (error instanceof ConsentError || error instanceof BotPasskeyError || error instanceof AuthenticationError || error instanceof ConsentProcessingError) throw error;
    throw new ConsentProcessingError(stage, reasonFor(error));
  }
}
export function consentFailureDetails(error: unknown): { stage: Stage; reason: Reason } {
  return {
    stage: error instanceof ConsentProcessingError && STAGES.some(stage => stage === error.stage) ? error.stage : "unknown",
    reason: error instanceof ConsentProcessingError && REASONS.some(reason => reason === error.reason) ? error.reason : "unavailable",
  };
}
export function logConsentFailure(error: unknown): void {
  try {
    console.info(JSON.stringify({ event: "bot.oauth.consent_failure", ...consentFailureDetails(error) }));
  } catch { /* Observations must never affect authorization or cleanup. */ }
}
