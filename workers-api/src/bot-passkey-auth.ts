import type { AuthenticatedSession } from "./types.ts";
export type BotPasskeyErrorCode =
  | "passkey_required"
  | "recent_login_required"
  | "passkey_flow_expired";
const MESSAGES: Record<BotPasskeyErrorCode, string> = {
  passkey_required: "パスキーの確認が必要です。最初からやり直してください。",
  recent_login_required:
    "安全のため、もう一度ログインしてから最初のパスキーを登録してください（ログインから10分以内に必要です）。",
  passkey_flow_expired:
    "確認の有効期限が切れました。もう一度「パスキーを登録」からやり直してください。",
};
export class BotPasskeyError extends Error {
  readonly code: BotPasskeyErrorCode;
  constructor(code: BotPasskeyErrorCode = "passkey_required") {
    super(MESSAGES[code]);
    this.code = code;
  }
}
/** First-passkey bootstrap also requires a recent first-factor sign-in . */
export const BOOTSTRAP_PRIMARY_AUTH_MAX_AGE_MS = 10 * 60 * 1000;
const PRIMARY_METHODS = new Set(["oauth", "password"]);
/**
 * True when the signed JWT `amr` has an `oauth` (e.g. Google) or `password` sign-in within
 * the last 10 minutes. Refreshing a (possibly stolen) refresh token keeps the original amr
 * timestamps, so only a real new sign-in satisfies this.
 */
export function hasRecentPrimaryAuth(
  session: AuthenticatedSession,
  now: number,
  maxAgeMs = BOOTSTRAP_PRIMARY_AUTH_MAX_AGE_MS,
): boolean {
  const nowSeconds = Math.floor(now / 1000);
  return (
    session.authentication?.methods.some(
      (m) =>
        PRIMARY_METHODS.has(m.method) &&
        Number.isFinite(m.timestamp) &&
        m.timestamp <= nowSeconds &&
        now - m.timestamp * 1000 <= maxAgeMs,
    ) ?? false
  );
}
export function requireRecentPrimaryAuth(
  session: AuthenticatedSession,
  now: number,
): void {
  if (!hasRecentPrimaryAuth(session, now))
    throw new BotPasskeyError("recent_login_required");
}
export function requireFreshPassword(
  session: AuthenticatedSession,
  flow: { subject: string; sessionId: string; startedAt: number },
  now: number,
): void {
  const auth = session.authentication;
  if (
    session.subject.toLowerCase() !== flow.subject ||
    !auth ||
    !flow.sessionId ||
    auth.sessionId === flow.sessionId ||
    now < flow.startedAt ||
    now - flow.startedAt >= 300000 ||
    !auth.methods.some(
      (m) =>
        m.method === "password" &&
        m.timestamp * 1000 > flow.startedAt &&
        m.timestamp <= Math.floor(now / 1000),
    )
  )
    throw new BotPasskeyError();
}
/**
 * First-passkey bootstrap via Supabase MFA TOTP. The browser verifies a TOTP code on the
 * same session that started the flow, which upgrades that session to aal2 and refreshes
 * its signed `amr` "totp" timestamp. We require all of:
 * - same subject and the same Supabase session that started the flow (TOTP upgrades in place),
 * - the signed JWT `aal` claim is "aal2",
 * - a signed `amr` "totp" entry newer than the flow start (a verify done before this flow
 *   — e.g. an older aal2 session — cannot be reused), and not in the future,
 * - within the same 5-minute window as the password path.
 */
export function requireFreshTotp(
  session: AuthenticatedSession,
  flow: { subject: string; sessionId: string; startedAt: number },
  now: number,
): void {
  const auth = session.authentication;
  if (
    session.subject.toLowerCase() !== flow.subject ||
    !auth ||
    !flow.sessionId ||
    auth.sessionId !== flow.sessionId ||
    auth.aal !== "aal2" ||
    now < flow.startedAt ||
    now - flow.startedAt >= 300000 ||
    !auth.methods.some(
      (m) =>
        m.method === "totp" &&
        m.timestamp * 1000 > flow.startedAt &&
        m.timestamp <= Math.floor(now / 1000),
    )
  )
    throw new BotPasskeyError();
}
/**
 * Bootstrap policy for the first Bot passkey.
 * - default ("totp"): TOTP aal2 + a first-factor sign-in within 10 minutes (パスワード確認を置き換え).
 * - allowPassword: the above OR the legacy fresh-password re-auth (併用). The password
 *   re-auth is itself a fresh first-factor sign-in on a new session.
 */
export function requireFreshBootstrapProof(
  session: AuthenticatedSession,
  flow: { subject: string; sessionId: string; startedAt: number },
  now: number,
  options: { allowPassword: boolean },
): void {
  try {
    requireFreshTotp(session, flow, now);
    requireRecentPrimaryAuth(session, now);
    return;
  } catch (error) {
    if (!options.allowPassword) throw error;
    try {
      requireFreshPassword(session, flow, now);
    } catch {
      throw error;
    }
  }
}
