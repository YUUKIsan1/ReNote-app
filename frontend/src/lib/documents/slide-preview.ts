/**
 * スライド埋め込みで iframe に出してよい提供元。CSP の frame-src もこの2つだけ。
 * next.config.ts の frame-src と一致させる（slide-preview.test.ts で確認）。
 */
export const SLIDE_FRAME_ORIGINS = ["https://docs.google.com", "https://www.canva.com"] as const

export type SlideKind = "google" | "google-published" | "canva" | "pdf" | "unsupported" | "invalid"

export type SlideInfo = {
  kind: SlideKind
  /** カードに出す提供元の名前。 */
  providerLabel: string
  /** iframe に出す URL。PDF・未対応・不正な URL は null。 */
  embedUrl: string | null
  thumbnailUrl: string | null
  /** 「新しいタブで開く」先（http(s) に正規化済み）。不正な URL は null。 */
  openUrl: string | null
  /** PDF のファイル名（カード表示用）。 */
  fileName: string | null
  /** プレビューできない理由（SlideUrlField で見せる）。 */
  reason: string | null
}

export function isAllowedSlideFrameUrl(embedUrl: string | null): embedUrl is string {
  if (!embedUrl) return false
  try {
    const url = new URL(embedUrl)
    return url.protocol === "https:" && (SLIDE_FRAME_ORIGINS as readonly string[]).includes(url.origin)
  } catch {
    return false
  }
}

export function describeSlideUrl(rawUrl: string): SlideInfo {
  const url = parseHttpUrl(rawUrl)
  if (!url) {
    return {
      kind: "invalid",
      providerLabel: "スライド資料",
      embedUrl: null,
      thumbnailUrl: null,
      openUrl: null,
      fileName: null,
      reason: "http(s) で始まる公開URLを入力してください。",
    }
  }

  const openUrl = url.toString()
  const embed = slideEmbedUrl(rawUrl)
  const embedUrl = isAllowedSlideFrameUrl(embed) ? embed : null
  const thumbnailUrl = slideThumbnailUrl(rawUrl)
  const base = { embedUrl, thumbnailUrl, openUrl, fileName: null, reason: null }

  if (isAllowedHost(url.hostname, "docs.google.com") && embedUrl) {
    const published = /^\/presentation\/d\/e\//.test(url.pathname)
    return { ...base, kind: published ? "google-published" : "google", providerLabel: "Google スライド" }
  }
  if (isAllowedHost(url.hostname, "canva.com") && embedUrl) {
    return { ...base, kind: "canva", providerLabel: "Canva" }
  }
  if (url.pathname.toLowerCase().endsWith(".pdf")) {
    return { ...base, kind: "pdf", providerLabel: "PDF", fileName: pdfFileName(url) }
  }
  return {
    ...base,
    kind: "unsupported",
    providerLabel: url.hostname,
    reason: "埋め込みに対応しているのは Google スライド・Canva の共有URLと、PDF（新しいタブで開く）です。このURLは新しいタブで開けます。",
  }
}

function pdfFileName(url: URL): string {
  const last = url.pathname.split("/").filter(Boolean).pop() ?? "document.pdf"
  try {
    return decodeURIComponent(last)
  } catch {
    return last
  }
}

export function slideEmbedUrl(rawUrl: string): string | null {
  const url = parseHttpUrl(rawUrl)
  if (!url) return null

  if (isAllowedHost(url.hostname, "docs.google.com")) {
    const publishedId = url.pathname.match(/^\/presentation\/d\/e\/([^/]+)/)?.[1]
    if (publishedId) {
      return `https://docs.google.com/presentation/d/e/${publishedId}/embed`
    }

    const fileId = googleSlideFileId(url)
    if (fileId) {
      return `https://docs.google.com/presentation/d/${fileId}/embed`
    }
  }

  const canvaParts = url.pathname.match(/^\/design\/([^/]+)(?:\/([^/]+))?/)
  if (isAllowedHost(url.hostname, "canva.com") && canvaParts?.[1]) {
    const designId = canvaParts[1]
    const token = canvaParts[2] && !["view", "edit", "watch", "present"].includes(canvaParts[2]) ? canvaParts[2] : null
    const embed = new URL(
      token ? `https://www.canva.com/design/${designId}/${token}/view` : `https://www.canva.com/design/${designId}/view`,
    )
    embed.searchParams.set("embed", "")
    return embed.toString()
  }

  // PDF は iframe で埋め込まない。カード + 新しいタブで開く だけにする。

  return null
}

/** Google file IDs can serve a first-slide thumbnail. Published `/d/e/` IDs, Canva, and PDFs cannot. */
export function slideThumbnailUrl(rawUrl: string): string | null {
  const url = parseHttpUrl(rawUrl)
  if (!url || !isAllowedHost(url.hostname, "docs.google.com")) return null

  const fileId = googleSlideFileId(url)
  if (!fileId) return null
  return `https://docs.google.com/presentation/d/${fileId}/thumbnail`
}

function googleSlideFileId(url: URL): string | null {
  const fileId = url.pathname.match(/^\/presentation\/d\/([^/]+)/)?.[1]
  if (!fileId || fileId === "e") return null
  return fileId
}

function isAllowedHost(hostname: string, root: string): boolean {
  return hostname === root || hostname.endsWith(`.${root}`)
}

function parseHttpUrl(value: string): URL | null {
  const trimmed = value.trim()
  if (!trimmed) return null
  const candidate = /^[a-zA-Z][a-zA-Z\d+\-.]*:/.test(trimmed) ? trimmed : `https://${trimmed}`

  try {
    const url = new URL(candidate)
    if (url.protocol !== "http:" && url.protocol !== "https:") return null
    if (!url.hostname) return null
    return url
  } catch {
    return null
  }
}
