/** Untrusted labels only. Never use these values for authorization or as links. */
export function botClientName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const text = value.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "").trim();
  return Array.from(text).slice(0, 64).join("") || null;
}

export function botRedirectHost(value: unknown): string | null {
  if (typeof value !== "string" || !value || value.length > 253) return null;
  try {
    const host = new URL(`https://${value}/`).hostname;
    return host === value && /^[a-z0-9.:[\]-]+$/.test(host) ? host : null;
  } catch {
    return null;
  }
}
