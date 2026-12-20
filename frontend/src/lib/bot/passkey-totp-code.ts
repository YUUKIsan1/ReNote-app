// Pure helpers for the Bot passkey TOTP step (no app imports, so node tests can load it).

export const TOTP_CODE_PATTERN = /^\d{6}$/
/** Longest input we accept before normalising (e.g. "１２３ ４５６" or "123-456"). */
export const TOTP_INPUT_MAX_LENGTH = 9

/**
 * Normalises user input to a 6-digit code, or null. Accepts ASCII/full-width digits and
 * ignores spaces (incl. full-width) and hyphens (ASCII/full-width) used as separators.
 * The input element has no `pattern`, so this is the single source of truth (Minor 2).
 */
export function normalizeTotpCode(raw: string): string | null {
  if (raw.length > TOTP_INPUT_MAX_LENGTH) return null
  const code = raw
    .replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/[\s\u3000\-‐－]/g, "")
  return TOTP_CODE_PATTERN.test(code) ? code : null
}

/** Supabase returns an SVG QR code; accept only an SVG data URL for <img src>. */
export function totpQrImageSource(qrCode: string): string | null {
  if (qrCode.startsWith("data:image/svg+xml")) return qrCode
  if (qrCode.trimStart().startsWith("<svg"))
    return `data:image/svg+xml;utf-8,${encodeURIComponent(qrCode)}`
  return null
}

/** Factors created by this screen carry this friendly-name prefix (Minor 3). */
export const BOT_TOTP_FRIENDLY_NAME_PREFIX = "ReNote Bot "
export function isBotTotpFactorName(name: string | null | undefined): boolean {
  return typeof name === "string" && name.startsWith(BOT_TOTP_FRIENDLY_NAME_PREFIX)
}
