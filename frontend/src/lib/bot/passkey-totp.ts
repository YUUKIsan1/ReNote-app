import { createSupabaseBrowserClient } from "@/lib/supabase/client"
import { apiFetchForReauthenticatedBotOwner } from "@/lib/api/client"
import { withTimeout } from "@/lib/async/with-timeout"
import type { BotRegistrationAuthentication } from "@/lib/bot/passkey-reauth"
import {
  BOT_TOTP_FRIENDLY_NAME_PREFIX,
  isBotTotpFactorName,
  normalizeTotpCode,
} from "@/lib/bot/passkey-totp-code"

/**
 * Supabase Auth MFA TOTP (Google Authenticator style) for the first Bot passkey.
 * Works for Google-only accounts: the current session is upgraded to aal2 in place.
 * The QR code and setup key are shown only on screen and never logged or stored.
 */
export type BotTotpSetup =
  | { mode: "verify"; factorId: string }
  | { mode: "enroll"; factorId: string; qrCode: string; secret: string }

export { normalizeTotpCode, totpQrImageSource } from "@/lib/bot/passkey-totp-code"

async function requireOwner(owner: string, signal: AbortSignal) {
  const { data, error } = await withTimeout(
    createSupabaseBrowserClient().auth.getUser(),
    8000,
  )
  signal.throwIfAborted()
  if (error || data.user?.id !== owner)
    throw new Error("Account verification failed")
}

/** Uses a verified TOTP factor when present; otherwise starts a fresh enrollment. */
export async function prepareBotTotp(
  owner: string,
  signal: AbortSignal,
): Promise<BotTotpSetup> {
  await requireOwner(owner, signal)
  const mfa = createSupabaseBrowserClient().auth.mfa
  const listed = await withTimeout(mfa.listFactors(), 8000)
  signal.throwIfAborted()
  if (listed.error) throw new Error("TOTP unavailable")
  const verified = listed.data.totp.find((f) => f.status === "verified")
  if (verified) return { mode: "verify", factorId: verified.id }
  // Abandoned enrollments stay "unverified"; remove only the ones this screen created
  // (friendly-name prefix) so a future MFA settings screen's pending factor is untouched.
  for (const factor of listed.data.all) {
    if (
      factor.factor_type === "totp" &&
      factor.status === "unverified" &&
      isBotTotpFactorName(factor.friendly_name)
    ) {
      await withTimeout(mfa.unenroll({ factorId: factor.id }), 8000)
      signal.throwIfAborted()
    }
  }
  const enrolled = await withTimeout(
    mfa.enroll({
      factorType: "totp",
      issuer: "ReNote",
      friendlyName: `${BOT_TOTP_FRIENDLY_NAME_PREFIX}${crypto.randomUUID().slice(0, 8)}`,
    }),
    8000,
  )
  signal.throwIfAborted()
  if (enrolled.error || enrolled.data.type !== "totp")
    throw new Error("TOTP unavailable")
  return {
    mode: "enroll",
    factorId: enrolled.data.id,
    qrCode: enrolled.data.totp.qr_code,
    secret: enrolled.data.totp.secret,
  }
}

/**
 * Verifies the 6-digit code on the current session (aal2) and returns a registration
 * client bound to the upgraded access token. Unlike the password path there is no
 * temporary session to dispose; the user's normal session simply becomes aal2.
 */
export async function verifyBotTotp(
  owner: string,
  factorId: string,
  rawCode: string,
  signal: AbortSignal,
): Promise<BotRegistrationAuthentication> {
  const code = normalizeTotpCode(rawCode)
  if (!code) throw new Error("Invalid code")
  await requireOwner(owner, signal)
  const result = await withTimeout(
    createSupabaseBrowserClient().auth.mfa.challengeAndVerify({
      factorId,
      code,
    }),
    15000,
  )
  signal.throwIfAborted()
  if (result.error || !result.data?.access_token || result.data.user?.id !== owner)
    throw new Error("TOTP verification failed")
  const fresh = { access_token: result.data.access_token, user: result.data.user }
  let disposed = false
  return {
    post: async <T>(
      operation: "authorize" | "finish",
      body: unknown,
      currentSignal: AbortSignal,
    ) => {
      if (disposed) throw new Error("Registration ended")
      return apiFetchForReauthenticatedBotOwner<T>(
        `/api/v1/bot/passkeys/registration/${operation}`,
        owner,
        fresh,
        {
          method: "POST",
          body: JSON.stringify(body),
          signal: AbortSignal.any([currentSignal, AbortSignal.timeout(15000)]),
        },
      )
    },
    dispose: () => {
      disposed = true
    },
  }
}
