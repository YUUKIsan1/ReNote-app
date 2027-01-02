export const SHARE_LIMITS = { title: 200, text: 10_000, url: 2_048, memo: 12_250 } as const

export function cleanShareBody(value: string): string {
  const body = value.replace(/\r\n?/g, "\n").replace(/[\p{Cc}\p{Cf}]/gu, char => char === "\n" || char === "\t" ? char : "")
  return body.trim() ? body : ""
}

export function cleanShareText(value: string): string {
  return cleanShareBody(value).trim()
}

/** Only complete, credential-free HTTP(S) URLs may become task links. */
export function shareExternalUrl(value: string): string | null {
  if (value.length > SHARE_LIMITS.url || !/^https?:\/\//i.test(value)) return null
  try {
    const url = new URL(value)
    return (url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password ? url.href : null
  } catch {
    return null
  }
}

// Suppress redundant fields without rewriting the shared text itself.
function joinFields(title: string, text: string, url: string): string {
  const includeTitle = title && !text.split("\n").some(line => line.trim() === title)
  const includeUrl = url && title !== url && !text.includes(url)
  return [includeTitle ? title : "", text, includeUrl ? url : ""].filter(Boolean).join("\n")
}

export function readShareTarget(params: Pick<URLSearchParams, "get">) {
  const raw = { title: cleanShareText(params.get("title") ?? ""), text: cleanShareBody(params.get("text") ?? ""), url: cleanShareText(params.get("url") ?? "") }
  const title = raw.title.slice(0, SHARE_LIMITS.title)
  const text = raw.text.slice(0, SHARE_LIMITS.text)
  const url = raw.url.slice(0, SHARE_LIMITS.url)
  // A rejected explicit URL stays plain text; never silently substitute a different target.
  const candidate = raw.url || (raw.text.match(/https?:\/\/[^\s<>"'\u3000-\u303f\uff08\uff09]+/i)?.[0] ?? "").replace(/[.,;!?]+$/, "")
  const externalUrl = shareExternalUrl(candidate)
  const memoText = joinFields(title, text, url).slice(0, SHARE_LIMITS.memo)
  const taskTitle = (title || text.trim().split("\n")[0].trim() || url).slice(0, SHARE_LIMITS.title)
  return { title, text, url, externalUrl, memoText, taskTitle, truncated: raw.title.length > title.length || raw.text.length > text.length || raw.url.length > url.length }
}
