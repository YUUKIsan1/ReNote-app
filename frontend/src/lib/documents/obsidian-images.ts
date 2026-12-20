import Markdown from "react-markdown"
import remarkGfm from "remark-gfm"
/**
 * Obsidian 取り込みの画像（png / jpg / gif / webp。SVG は扱わない）。
 * - 拡張子と先頭バイト（マジックナンバー）が一致したものだけ。
 * - 保存先は公開バケット `document-images` の `<uid>/obsidian/<sha256>.<ext>`（推測しにくい URL、一覧不可）。
 * - 本文の `![[画像]]` / `![](相対パス)` を、保存した https URL の通常の Markdown 画像に書き換える。
 */
export const IMAGE_MAX_BYTES = 5 * 1_048_576
export const IMAGE_MAX_COUNT = 100
export const IMAGE_MAX_TOTAL_BYTES = 50 * 1_048_576
export const DOCUMENT_IMAGES_BUCKET = "document-images"

export type ImageMime = "image/png" | "image/jpeg" | "image/gif" | "image/webp"

const EXT_MIME: Record<string, ImageMime> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
}

const MIME_EXT: Record<ImageMime, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
}

export function imageMimeForPath(path: string): ImageMime | null {
  const ext = /\.([A-Za-z0-9]+)$/.exec(path)?.[1]?.toLowerCase()
  return ext ? (EXT_MIME[ext] ?? null) : null
}

export function sniffImageMime(bytes: Uint8Array): ImageMime | null {
  const b = bytes
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a) return "image/png"
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg"
  if (b.length >= 6 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38 && (b[4] === 0x37 || b[4] === 0x39) && b[5] === 0x61) return "image/gif"
  if (b.length >= 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return "image/webp"
  return null
}

export type ImportImage = { path: string; bytes: Uint8Array; mime: ImageMime }

export async function imageObjectPath(userId: string, image: ImportImage) {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", image.bytes.slice().buffer))
  const hex = Array.from(digest, (x) => x.toString(16).padStart(2, "0")).join("")
  return `${userId}/obsidian/${hex}.${MIME_EXT[image.mime]}`
}

function key(value: string) {
  return value.normalize("NFC").toLowerCase()
}

function folderOf(path: string) {
  const i = path.lastIndexOf("/")
  return i >= 0 ? path.slice(0, i) : ""
}

/** a/b/../c → a/c。Vault の外に出るものは null。 */
export function joinVaultPath(folder: string, relative: string): string | null {
  const out: string[] = folder ? folder.split("/") : []
  for (const part of relative.split("/")) {
    if (!part || part === ".") continue
    if (part === "..") {
      if (out.length === 0) return null
      out.pop()
      continue
    }
    out.push(part)
  }
  return out.join("/")
}

/** Obsidian と同じく: 完全なパス → 同じフォルダ → ファイル名が1つだけ → ルートに近いものが1つだけ。 */
export function resolveImagePath(target: string, notePath: string, imagePaths: readonly string[]): string | null {
  const t = key(target.replace(/^\/+/, ""))
  if (!t) return null
  const exact = imagePaths.filter((p) => key(p) === t)
  if (exact.length === 1) return exact[0]
  const relative = joinVaultPath(folderOf(notePath), target)
  if (relative !== null) {
    const rel = imagePaths.filter((p) => key(p) === key(relative))
    if (rel.length === 1) return rel[0]
  }
  if (t.includes("/")) {
    const suffix = imagePaths.filter((p) => key(p).endsWith(`/${t}`))
    return suffix.length === 1 ? suffix[0] : null
  }
  const byName = imagePaths.filter((p) => key(p.slice(p.lastIndexOf("/") + 1)) === t)
  if (byName.length <= 1) return byName[0] ?? null
  const folder = key(folderOf(notePath))
  const same = byName.filter((p) => key(folderOf(p)) === folder)
  if (same.length === 1) return same[0]
  const depth = (p: string) => p.split("/").length
  const min = Math.min(...byName.map(depth))
  const shallow = byName.filter((p) => depth(p) === min)
  return shallow.length === 1 ? shallow[0] : null
}

function rewriteSegment(text: string, notePath: string, imagePaths: readonly string[], urls: ReadonlyMap<string, string>) {
  const lookup = (target: string) => {
    const resolved = resolveImagePath(target, notePath, imagePaths)
    return resolved ? (urls.get(resolved) ?? null) : null
  }
  return text
    .replace(/!\[\[([^\[\]\n|#]{1,200})(?:#[^\[\]\n|]*)?(?:\|([^\[\]\n]{0,200}))?\]\]/g, (whole, target: string, alias?: string) => {
      if (!imageMimeForPath(target.trim())) return whole
      const url = lookup(target.trim())
      if (!url) return whole
      const alt = alias && !/^\d+(x\d+)?$/.test(alias.trim()) ? alias.trim() : target.trim().replace(/^.*\//, "")
      return `![${alt.replace(/[\[\]]/g, "")}](${url})`
    })
    .replace(/!\[([^\]\n]{0,200})\]\(\s*(<[^>\n]+>|[^)\s]+)(\s+"[^"\n]*")?\s*\)/g, (whole, alt: string, rawDest: string) => {
      const dest = rawDest.startsWith("<") ? rawDest.slice(1, -1) : rawDest
      if (/^[a-z][a-z0-9+.-]*:/i.test(dest) || dest.startsWith("//")) return whole
      let decoded = dest
      try {
        decoded = decodeURIComponent(dest)
      } catch {
        return whole
      }
      if (!imageMimeForPath(decoded)) return whole
      const url = lookup(decoded)
      return url ? `![${alt}](${url})` : whole
    })
}

type MdastNode = {
  type: string
  position?: { start: { offset?: number }; end: { offset?: number } }
  children?: MdastNode[]
}

const CAPTURED = Symbol("markdown-code-ranges")

/**
 * 本文のうち「コード」の範囲（[開始, 終了) の文字位置）。ここは書き換えない（review）。
 * 表示（MarkdownContent: react-markdown + remark-gfm）と同じ CommonMark 構文解析の結果から、
 * code（フェンス・インデント。引用・リストの中も）と inlineCode のノードの位置を使う。
 * 自前の判定はしない（見出し直後のインデント、引用内の ~~~、コードスパン内の \ なども表示と一致する）。
 * 依存を増やさないため、react-markdown の処理の remark 段階で構文木を受け取り、そこで処理を打ち切る。
 * 解析できなかったときは、本文全体をコード扱いにして書き換えない（安全側）。
 */
export function markdownCodeRanges(body: string): Array<[number, number]> {
  const ranges: Array<[number, number]> = []
  const collect = (node: MdastNode) => {
    if (node.type === "code" || node.type === "inlineCode") {
      const start = node.position?.start.offset
      const end = node.position?.end.offset
      if (typeof start === "number" && typeof end === "number") ranges.push([start, end])
      return
    }
    for (const child of node.children ?? []) collect(child)
  }
  const capture = () => (tree: MdastNode) => {
    collect(tree)
    throw CAPTURED
  }
  try {
    Markdown({ children: body, remarkPlugins: [remarkGfm, capture] })
  } catch (error) {
    if (error === CAPTURED) return ranges.sort((x, y) => x[0] - y[0])
  }
  return [[0, body.length]]
}

/** コード（フェンス・インデント・インラインコード）の中は書き換えない。 */
export function rewriteImageLinks(
  body: string,
  notePath: string,
  imagePaths: readonly string[],
  urls: ReadonlyMap<string, string>,
): string {
  if (imagePaths.length === 0 || !body.includes("![")) return body
  let out = ""
  let cursor = 0
  for (const [start, end] of markdownCodeRanges(body)) {
    if (start < cursor) continue
    out += rewriteSegment(body.slice(cursor, start), notePath, imagePaths, urls) + body.slice(start, end)
    cursor = end
  }
  return out + rewriteSegment(body.slice(cursor), notePath, imagePaths, urls)
}

export type ImageUploader = (objectPath: string, bytes: Uint8Array, mime: ImageMime) => Promise<string>

/** 画像を順に保存し、Vault パス → 公開 URL の対応を返す。失敗した画像は failed に入る（本文は元のまま）。 */
export async function uploadImportImages(
  images: readonly ImportImage[],
  userId: string,
  upload: ImageUploader,
  onProgress?: (done: number) => void,
): Promise<{ urls: Map<string, string>; failed: string[] }> {
  const urls = new Map<string, string>()
  const failed: string[] = []
  let done = 0
  for (const image of images) {
    try {
      const url = await upload(await imageObjectPath(userId, image), image.bytes, image.mime)
      if (/^https:\/\//.test(url)) urls.set(image.path, url)
      else failed.push(image.path)
    } catch {
      failed.push(image.path)
    }
    done += 1
    onProgress?.(done)
  }
  return { urls, failed }
}
