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

// Compare whole, consecutive lines without rewriting the original body.
function containsLines(text: string, field: string): boolean {
  const block = (value: string) => "\n" + value.split("\n").map(line => line.trim()).join("\n") + "\n"
  return block(text).includes(block(field))
}

function* embeddedUrls(text: string) {
  const token = /[()\n\u2028\u2029]|https?:\/\//gi
  let wrappers = 0
  let match
  while ((match = token.exec(text)) !== null) {
    // Only parentheses on this line can enclose a URL.
    if (match[0] === "\n" || match[0] === "\u2028" || match[0] === "\u2029") {
      wrappers = 0
      continue
    }
    if (match[0] === "(") {
      wrappers++
      continue
    }
    if (match[0] === ")") {
      wrappers = Math.max(0, wrappers - 1)
      continue
    }
    let end = token.lastIndex
    let depth = 0
    // Stop at the wrapper's closing parenthesis, keeping pairs inside the URL.
    while (end < text.length && !/[\s<>"'\u3000-\u303f\uff08\uff09]/.test(text[end])) {
      if (text[end] === "(") depth++
      if (text[end] === ")") {
        if (depth === 0 && wrappers > 0) break
        if (depth > 0) depth--
      }
      end++
    }
    if (end === token.lastIndex) continue
    token.lastIndex = end
    yield text.slice(match.index, end).replace(/[.,;!?]+$/, "")
  }
}

export function appendShareUrl(body: string, url: string): string {
  if (!url || containsLines(body, url)) return body
  const target = shareExternalUrl(url)
  if (target) {
    for (const candidate of embeddedUrls(body)) {
      if (shareExternalUrl(candidate) === target) return body
    }
  }
  return body ? body + "\n" + url : url
}

function joinFields(title: string, text: string, url: string): string {
  const includeTitle = title && !containsLines(text, title)
  const body = [includeTitle ? title : "", text].filter(Boolean).join("\n")
  return appendShareUrl(body, url)
}

export function readShareTarget(params: Pick<URLSearchParams, "get">) {
  const raw = { title: cleanShareText(params.get("title") ?? ""), text: cleanShareBody(params.get("text") ?? ""), url: cleanShareText(params.get("url") ?? "") }
  const title = raw.title.slice(0, SHARE_LIMITS.title)
  const text = raw.text.slice(0, SHARE_LIMITS.text)
  const url = raw.url.slice(0, SHARE_LIMITS.url)
  // A rejected explicit URL stays plain text; never silently substitute a different target.
  const candidate = raw.url || embeddedUrls(raw.text).next().value || ""
  const externalUrl = shareExternalUrl(candidate)
  const memoText = joinFields(title, text, url).slice(0, SHARE_LIMITS.memo)
  const taskTitle = (title || text.trim().split("\n")[0].trim() || url).slice(0, SHARE_LIMITS.title)
  return { title, text, url, externalUrl, memoText, taskTitle, truncated: raw.title.length > title.length || raw.text.length > text.length || raw.url.length > url.length }
}
