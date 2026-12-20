/**
 * Obsidian Vault の .md 取り込み（一方向。ReNote から Vault へは書き戻さない）。
 * ブラウザでファイルを読み、frontmatter・タグ・パスを整えて、50件ずつ Workers に送る。
 * Workers 側でも同じ検証をやり直す（ここの検証は利用者に早く知らせるためのもの）。
 */
import {
  IMAGE_MAX_BYTES,
  IMAGE_MAX_COUNT,
  IMAGE_MAX_TOTAL_BYTES,
  imageMimeForPath,
  sniffImageMime,
  type ImportImage,
} from "./obsidian-images.ts"
import { createZipBudget, listZipEntries, readZipEntry, ZipEntryError, ZipLimitError } from "./zip-reader.ts"

export const IMPORT_MAX_FILES = 300
export const IMPORT_MAX_FILE_BYTES = 1_048_576
export const IMPORT_MAX_TOTAL_BYTES = 20 * 1_048_576
export const IMPORT_BATCH_MAX = 50
export const IMPORT_BATCH_MAX_BYTES = 5 * 1_048_576
const FRONTMATTER_MAX_CHARS = 65_536
const PATH_MAX = 512

export type ImportSkipReason =
  | "not_markdown"
  | "hidden"
  | "invalid_path"
  | "too_large"
  | "total_exceeded"
  | "count_exceeded"
  | "invalid_text"
  | "exists"
  | "duplicate"
  | "invalid_body"
  | "failed"
  | "invalid_image"
  | "image_too_large"
  | "quota_exceeded"
  | "image_quota_exceeded"
  | "image_count_exceeded"
  | "image_total_exceeded"
  | "unsupported_entry"
  | "image_upload_failed"

export const IMPORT_SKIP_LABELS: Record<ImportSkipReason, string> = {
  not_markdown: ".md・画像以外（取り込みません）",
  hidden: "隠しフォルダ（.obsidian など）",
  invalid_path: "ファイル名・フォルダ名が使えません",
  too_large: "1ファイル 1MB を超えています",
  total_exceeded: "合計 20MB を超えた分",
  count_exceeded: "300件を超えた分",
  invalid_text: "UTF-8 のテキストとして読めません",
  exists: "取り込み済み（上書きしません）",
  duplicate: "同じパスが重複しています",
  invalid_body: "本文が読めません",
  failed: "送信に失敗しました",
  invalid_image: "画像として読めません（png / jpg / gif / webp のみ）",
  image_too_large: "画像が 5MB を超えています",
  image_count_exceeded: "画像 100枚を超えた分",
  image_total_exceeded: "画像の合計 50MB を超えた分",
  unsupported_entry: "zip 内の読めない項目（暗号化・リンクなど）",
  image_upload_failed: "画像を保存できませんでした",
  quota_exceeded: "本文の容量の上限（無料プラン 5MB）を超えるため取り込みませんでした",
  image_quota_exceeded: "画像の容量の上限（無料プラン 20MB）を超えるため保存しませんでした",
}

export type ImportItem = {
  path: string
  title?: string
  body: string
  tags: string[]
  aliases: string[]
}

export type ImportSkip = { path: string; reason: ImportSkipReason }

const CONTROL = /[\u0000-\u001f\u007f]/

/** パスの検証（Workers の normalizeImportPath と同じ規則）。隠しフォルダは別の理由にする。 */
export function checkImportPath(raw: string): { path: string } | { reason: ImportSkipReason } {
  const path = raw.normalize("NFC")
  if (!path || path.length > PATH_MAX || CONTROL.test(path) || path.includes("\\")) return { reason: "invalid_path" }
  if (path.startsWith("/") || /^[A-Za-z]:/.test(path)) return { reason: "invalid_path" }
  const segments = path.split("/")
  for (const segment of segments) {
    if (!segment || segment === "." || segment === ".." || segment.trim() !== segment) return { reason: "invalid_path" }
  }
  if (segments.some((segment) => segment.startsWith("."))) return { reason: "hidden" }
  if (!/\.md$/i.test(path) && !imageMimeForPath(path)) return { reason: "not_markdown" }
  return { path }
}

/** フォルダ選択では先頭に Vault のフォルダ名が付くので、全件に共通なら外す。 */
export function stripCommonRoot(paths: string[]): string[] {
  if (paths.length === 0) return paths
  const first = paths[0].split("/")
  if (first.length < 2) return paths
  const root = `${first[0]}/`
  return paths.every((p) => p.startsWith(root) && p.length > root.length) ? paths.map((p) => p.slice(root.length)) : paths
}

export function normalizeImportTag(raw: string): string | null {
  const tag = raw.replace(/^#+/, "").replace(/\//g, "-").normalize("NFC").toLowerCase().trim()
  return tag && /^[\p{L}\p{N}_-]{1,32}$/u.test(tag) ? tag : null
}

/** 1つのスカラー値。読めない形（複数行・エスケープ・アンカーなど）は null。 */
function scalar(value: string): string | null {
  const v = value.trim()
  if (!v) return ""
  if (v.startsWith('"')) {
    if (v.length < 2 || !v.endsWith('"') || v.slice(1, -1).includes('"') || v.includes("\\")) return null
    return v.slice(1, -1)
  }
  if (v.startsWith("'")) {
    if (v.length < 2 || !v.endsWith("'")) return null
    const inner = v.slice(1, -1)
    if (/'(?!')/.test(inner.replace(/''/g, ""))) return null
    return inner.replace(/''/g, "'")
  }
  // ブロック（| >）・フロー map・アンカー／参照・型タグ・入れ子のリストは対応しない。
  if (/^[|>{&*!\[\]]/.test(v)) return null
  return v.replace(/\s+#.*$/, "").trim()
}

/** `[a, "b, c"]` 形式。引用符の中のカンマでは分けない。読めない形は null。 */
function flowList(value: string): string[] | null {
  const v = value.trim()
  if (!v.startsWith("[")) return null
  if (!v.endsWith("]")) return null
  const inner = v.slice(1, -1)
  const parts: string[] = []
  let current = ""
  let quote: string | null = null
  for (const ch of inner) {
    if (quote) {
      current += ch
      if (ch === quote) quote = null
    } else if (ch === '"' || ch === "'") {
      quote = ch
      current += ch
    } else if (ch === ",") {
      parts.push(current)
      current = ""
    } else if (ch === "[" || ch === "{") {
      return null
    } else {
      current += ch
    }
  }
  if (quote) return null
  parts.push(current)
  const values: string[] = []
  for (const part of parts) {
    if (!part.trim()) continue
    const parsed = scalar(part)
    if (parsed === null) return null
    if (parsed) values.push(parsed)
  }
  return values
}

export type Frontmatter = {
  title?: string
  tags: string[]
  aliases: string[]
  ignoredKeys: number
  /** title・tags・aliases が読めない形だったとき true。frontmatter は本文に残す（黙って捨てない）。 */
  unsupported: boolean
  body: string
}

/**
 * 先頭の YAML frontmatter から title / tags(tag) / aliases(alias) だけを読む最小パーサー。
 * YAML ライブラリは使わない。対応するのは 1行の値・`[a, "b"]`・`- item` のリスト（インデントなしも可）。
 * 閉じていないものは frontmatter なしとして扱い、title・tags・aliases が読めない形（複数行の値など）なら
 * unsupported として frontmatter を本文に残す。
 */
export function parseFrontmatter(text: string): Frontmatter {
  const source = text.replace(/^\uFEFF/, "")
  const empty = { tags: [], aliases: [], ignoredKeys: 0, unsupported: false, body: source }
  const open = /^---[ \t]*\r?\n/.exec(source)
  if (!open) return empty
  const rest = source.slice(open[0].length)
  const close = /(^|\r?\n)(---|\.\.\.)[ \t]*(\r?\n|$)/.exec(rest)
  if (!close || close.index > FRONTMATTER_MAX_CHARS) return empty
  const yaml = rest.slice(0, close.index)
  const body = rest.slice(close.index + close[0].length)
  const unsupported = { ...empty, unsupported: true }

  const values: Record<string, string[]> = {}
  // 今リストを読んでいる既知の項目。未知の項目の続き行は "ignored"。
  let current: string | "ignored" | null = null
  let ignoredKeys = 0
  let afterKnownScalar = false
  for (const line of yaml.split(/\r?\n/)) {
    if (!line.trim() || line.trimStart().startsWith("#")) continue
    const item = /^(\s*)-(?:\s+(.*))?$/.exec(line)
    if (item && current) {
      if (current === "ignored") continue
      const parsed = scalar(item[2] ?? "")
      if (parsed === null) return unsupported
      if (parsed) values[current].push(parsed)
      continue
    }
    const pair = /^([A-Za-z_][\w-]*)\s*:(?:\s+(.*)|\s*)$/.exec(line)
    if (!pair) {
      if (afterKnownScalar && /^\s/.test(line)) return unsupported
      // 既知の項目の続き（複数行の値など）は読めないので、黙って捨てずに原文を残す。
      if (current && current !== "ignored") return unsupported
      if (/^\s/.test(line) && current === "ignored") continue
      current = null
      continue
    }
    afterKnownScalar = false
    const key = pair[1].toLowerCase()
    const known = key === "title" || key === "tags" || key === "tag" || key === "aliases" || key === "alias"
    if (!known) {
      ignoredKeys += 1
      current = "ignored"
      continue
    }
    const target = key === "tag" ? "tags" : key === "alias" ? "aliases" : key
    values[target] ??= []
    const raw = pair[2] ?? ""
    if (!raw.trim()) {
      // `title:` だけ（値なし）は空として扱う。続き行があれば上で unsupported になる。
      current = target === "title" ? null : target
      afterKnownScalar = target === "title"
      continue
    }
    current = null
    if (target !== "title" && raw.trim().startsWith("[")) {
      const list = flowList(raw)
      if (!list) return unsupported
      values[target].push(...list)
      continue
    }
    const parsed = scalar(raw)
    if (parsed === null) return unsupported
    if (target === "tags") values[target].push(...parsed.split(/[,\s]+/).filter(Boolean))
    else if (parsed) values[target].push(parsed)
    // 1行の値のあとにインデントされた続き行（複数行の値）があれば読めない形。
    afterKnownScalar = true
  }
  const title = values.title?.[0]?.trim()
  return {
    ...(title ? { title } : {}),
    tags: values.tags ?? [],
    aliases: values.aliases ?? [],
    ignoredKeys,
    unsupported: false,
    body,
  }
}

/** 本文中の `#tag`（コード内は除く）。数字だけのものは Obsidian と同じくタグにしない。 */
export function extractInlineTags(body: string): string[] {
  const withoutCode = body
    .replace(/^(```|~~~)[^\n]*\n[\s\S]*?^\1[^\n]*$/gm, "")
    .replace(/`[^`\n]*`/g, "")
  const tags: string[] = []
  for (const match of withoutCode.matchAll(/(^|[\s(])#([\p{L}\p{N}_/-]+)/gu)) {
    if (/^[\d/_-]+$/.test(match[2])) continue
    tags.push(match[2])
  }
  return tags
}

export function collectTags(frontmatterTags: string[], body: string): string[] {
  const tags: string[] = []
  for (const raw of [...frontmatterTags, ...extractInlineTags(body)]) {
    const tag = normalizeImportTag(raw)
    if (tag && !tags.includes(tag)) tags.push(tag)
    if (tags.length === 12) break
  }
  return tags
}

export type ImportSourceFile = { path: string; size: number; read: () => Promise<ArrayBuffer> }

export type ImportPlan = {
  items: ImportItem[]
  images: ImportImage[]
  skipped: ImportSkip[]
  ignoredKeys: number
  unsupportedFrontmatter: number
}

export async function buildImportPlan(files: ImportSourceFile[]): Promise<ImportPlan> {
  const paths = stripCommonRoot(files.map((f) => f.path.replace(/\\/g, "/")))
  const items: ImportItem[] = []
  const images: ImportImage[] = []
  const skipped: ImportSkip[] = []
  const seen = new Set<string>()
  let total = 0
  let imageTotal = 0
  let ignoredKeys = 0
  let unsupportedFrontmatter = 0
  const decoder = new TextDecoder("utf-8", { fatal: true })

  for (let i = 0; i < files.length; i += 1) {
    const checked = checkImportPath(paths[i])
    if (!("path" in checked)) {
      skipped.push({ path: paths[i], reason: checked.reason })
      continue
    }
    const path = checked.path
    if (seen.has(path)) {
      skipped.push({ path, reason: "duplicate" })
      continue
    }
    const size = files[i].size

    const mime = imageMimeForPath(path)
    if (mime) {
      if (images.length >= IMAGE_MAX_COUNT) { skipped.push({ path, reason: "image_count_exceeded" }); continue }
      if (size > IMAGE_MAX_BYTES) { skipped.push({ path, reason: "image_too_large" }); continue }
      if (imageTotal + size > IMAGE_MAX_TOTAL_BYTES) { skipped.push({ path, reason: "image_total_exceeded" }); continue }
      let bytes: Uint8Array
      try {
        bytes = new Uint8Array(await files[i].read())
      } catch (error) {
        if (error instanceof ZipLimitError) throw error
        skipped.push({ path, reason: error instanceof ZipEntryError && error.reason === "too_large" ? "image_too_large" : "invalid_image" })
        continue
      }
      if (bytes.byteLength > IMAGE_MAX_BYTES) { skipped.push({ path, reason: "image_too_large" }); continue }
      if (sniffImageMime(bytes) !== mime) { skipped.push({ path, reason: "invalid_image" }); continue }
      if (imageTotal + Math.max(size, bytes.byteLength) > IMAGE_MAX_TOTAL_BYTES) { skipped.push({ path, reason: "image_total_exceeded" }); continue }
      seen.add(path)
      imageTotal += Math.max(size, bytes.byteLength)
      images.push({ path, bytes, mime })
      continue
    }

    if (items.length >= IMPORT_MAX_FILES) { skipped.push({ path, reason: "count_exceeded" }); continue }
    if (size > IMPORT_MAX_FILE_BYTES) { skipped.push({ path, reason: "too_large" }); continue }
    if (total + size > IMPORT_MAX_TOTAL_BYTES) { skipped.push({ path, reason: "total_exceeded" }); continue }
    let text: string
    let actualSize: number
    try {
      const buffer = await files[i].read()
      if (buffer.byteLength > IMPORT_MAX_FILE_BYTES) { skipped.push({ path, reason: "too_large" }); continue }
      // 合計は宣言サイズだけでなく、実際に読んだバイト数でも判定する（大きい方。review）。
      actualSize = Math.max(size, buffer.byteLength)
      if (total + actualSize > IMPORT_MAX_TOTAL_BYTES) { skipped.push({ path, reason: "total_exceeded" }); continue }
      text = decoder.decode(buffer)
    } catch (error) {
      if (error instanceof ZipLimitError) throw error
      skipped.push({ path, reason: error instanceof ZipEntryError && error.reason === "too_large" ? "too_large" : "invalid_text" })
      continue
    }
    if (text.includes("\u0000")) { skipped.push({ path, reason: "invalid_text" }); continue }
    seen.add(path)
    total += actualSize
    const fm = parseFrontmatter(text)
    ignoredKeys += fm.ignoredKeys
    if (fm.unsupported) unsupportedFrontmatter += 1
    items.push({
      path,
      ...(fm.title ? { title: fm.title.slice(0, 200) } : {}),
      body: fm.body,
      tags: collectTags(fm.tags, fm.body),
      aliases: fm.aliases.slice(0, 20),
    })
  }
  return { items, images, skipped, ignoredKeys, unsupportedFrontmatter }
}

/**
 * zip の中身を取り込み元のファイルとして並べる（展開は read() のときにストリーミングで）。
 * 展開の合計・圧縮率の上限を超えたら read() が ZipLimitError を投げ、取り込み全体を止める。
 */
export async function expandZipSources(zip: Blob): Promise<{ sources: ImportSourceFile[]; skipped: ImportSkip[] }> {
  const entries = await listZipEntries(zip)
  const budget = createZipBudget()
  const sources: ImportSourceFile[] = []
  const skipped: ImportSkip[] = []
  for (const entry of entries) {
    if (entry.directory) continue
    if (entry.unreadable) {
      skipped.push({ path: entry.path, reason: "unsupported_entry" })
      continue
    }
    const maxBytes = imageMimeForPath(entry.path) ? IMAGE_MAX_BYTES : IMPORT_MAX_FILE_BYTES
    sources.push({
      path: entry.path,
      size: entry.uncompressedSize,
      read: async () => {
        const bytes = await readZipEntry(zip, entry, maxBytes, budget)
        return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
      },
    })
  }
  return { sources, skipped }
}

/** 50件・約5MB ごとに分ける（Workers の上限 6MB より小さく）。 */
export function toImportBatches(items: ImportItem[]): ImportItem[][] {
  const encoder = new TextEncoder()
  const batches: ImportItem[][] = []
  let current: ImportItem[] = []
  let bytes = 0
  for (const item of items) {
    const size = encoder.encode(JSON.stringify(item)).length
    if (current.length > 0 && (current.length >= IMPORT_BATCH_MAX || bytes + size > IMPORT_BATCH_MAX_BYTES)) {
      batches.push(current)
      current = []
      bytes = 0
    }
    current.push(item)
    bytes += size
  }
  if (current.length > 0) batches.push(current)
  return batches
}
