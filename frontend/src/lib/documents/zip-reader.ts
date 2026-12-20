/**
 * Obsidian Vault の zip をブラウザで読む（ライブラリなし、`DecompressionStream('deflate-raw')`）。
 * zip bomb 対策:
 * - 中央ディレクトリの宣言サイズは信用しない。展開は**ストリーミングで実バイトを数え**、上限を超えた時点で止める。
 * - 1エントリの圧縮率が上限を超えたら、取り込み全体を中止する（ZipLimitError）。
 * - zip64・暗号化・シンボリックリンク・ネストした zip は扱わない（読まない）。
 * ファイルシステムには何も書かない。パスは呼び出し側で検証する。
 */
export const ZIP_MAX_BYTES = 50 * 1_048_576
export const ZIP_MAX_ENTRIES = 2_000
export const ZIP_MAX_TOTAL_UNCOMPRESSED = 100 * 1_048_576
export const ZIP_MAX_RATIO = 100

export type ZipLimitReason = "zip_too_large" | "too_many_entries" | "total_exceeded" | "ratio_exceeded" | "unsupported" | "corrupt"

export class ZipLimitError extends Error {
  readonly reason: ZipLimitReason
  constructor(reason: ZipLimitReason) {
    super(`zip: ${reason}`)
    this.name = "ZipLimitError"
    this.reason = reason
  }
}

/** 1エントリだけ読めなかったとき（全体は続ける）。 */
export class ZipEntryError extends Error {
  readonly reason: "too_large" | "corrupt" | "unsupported"
  constructor(reason: "too_large" | "corrupt" | "unsupported") {
    super(`zip entry: ${reason}`)
    this.name = "ZipEntryError"
    this.reason = reason
  }
}

export type ZipEntry = {
  path: string
  method: number
  compressedSize: number
  uncompressedSize: number
  localHeaderOffset: number
  directory: boolean
  /** 暗号化・シンボリックリンク・未対応の圧縮方式。読まずにスキップする。 */
  unreadable: boolean
}

const EOCD_SIG = 0x06054b50
const CDH_SIG = 0x02014b50
const LFH_SIG = 0x04034b50

async function bytesOf(blob: Blob, start: number, end: number) {
  return new Uint8Array(await blob.slice(start, end).arrayBuffer())
}

function decodeName(bytes: Uint8Array, utf8Flag: boolean) {
  if (utf8Flag) return new TextDecoder("utf-8").decode(bytes)
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes)
  } catch {
    // 日本語 Windows で作った zip（UTF-8 フラグなし）。
    try {
      return new TextDecoder("shift_jis").decode(bytes)
    } catch {
      return new TextDecoder("utf-8").decode(bytes)
    }
  }
}

export async function listZipEntries(blob: Blob): Promise<ZipEntry[]> {
  if (blob.size > ZIP_MAX_BYTES) throw new ZipLimitError("zip_too_large")
  if (blob.size < 22) throw new ZipLimitError("corrupt")
  const tailStart = Math.max(0, blob.size - (22 + 0xffff))
  const tail = await bytesOf(blob, tailStart, blob.size)
  const tv = new DataView(tail.buffer, tail.byteOffset, tail.byteLength)
  let eocd = -1
  for (let i = tail.length - 22; i >= 0; i -= 1) {
    if (tv.getUint32(i, true) === EOCD_SIG) {
      eocd = i
      break
    }
  }
  if (eocd < 0) throw new ZipLimitError("corrupt")
  const total = tv.getUint16(eocd + 10, true)
  const cdSize = tv.getUint32(eocd + 12, true)
  const cdOffset = tv.getUint32(eocd + 16, true)
  if (total === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) throw new ZipLimitError("unsupported")
  if (total > ZIP_MAX_ENTRIES) throw new ZipLimitError("too_many_entries")
  if (cdOffset + cdSize > blob.size) throw new ZipLimitError("corrupt")

  const cd = await bytesOf(blob, cdOffset, cdOffset + cdSize)
  const v = new DataView(cd.buffer, cd.byteOffset, cd.byteLength)
  const entries: ZipEntry[] = []
  let p = 0
  for (let n = 0; n < total; n += 1) {
    if (p + 46 > cd.length || v.getUint32(p, true) !== CDH_SIG) throw new ZipLimitError("corrupt")
    const madeBy = v.getUint16(p + 4, true)
    const flags = v.getUint16(p + 8, true)
    const method = v.getUint16(p + 10, true)
    const compressedSize = v.getUint32(p + 20, true)
    const uncompressedSize = v.getUint32(p + 24, true)
    const nameLen = v.getUint16(p + 28, true)
    const extraLen = v.getUint16(p + 30, true)
    const commentLen = v.getUint16(p + 32, true)
    const externalAttrs = v.getUint32(p + 38, true)
    const localHeaderOffset = v.getUint32(p + 42, true)
    if (p + 46 + nameLen > cd.length) throw new ZipLimitError("corrupt")
    if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff || localHeaderOffset === 0xffffffff) {
      throw new ZipLimitError("unsupported")
    }
    const path = decodeName(cd.subarray(p + 46, p + 46 + nameLen), (flags & 0x800) !== 0)
    const unixMode = madeBy >> 8 === 3 ? externalAttrs >>> 16 : 0
    const symlink = (unixMode & 0xf000) === 0xa000
    const encrypted = (flags & 0x1) !== 0
    entries.push({
      path,
      method,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
      directory: path.endsWith("/"),
      unreadable: symlink || encrypted || (method !== 0 && method !== 8),
    })
    p += 46 + nameLen + extraLen + commentLen
  }
  return entries
}

/** 展開済みバイト数の共有予算（zip 全体で 100MB）。 */
export type ZipBudget = { remaining: number }

export function createZipBudget(): ZipBudget {
  return { remaining: ZIP_MAX_TOTAL_UNCOMPRESSED }
}

export async function readZipEntry(blob: Blob, entry: ZipEntry, maxBytes: number, budget: ZipBudget): Promise<Uint8Array> {
  if (entry.unreadable || entry.directory) throw new ZipEntryError("unsupported")
  if (entry.uncompressedSize > maxBytes) throw new ZipEntryError("too_large")
  const header = await bytesOf(blob, entry.localHeaderOffset, entry.localHeaderOffset + 30)
  const hv = new DataView(header.buffer, header.byteOffset, header.byteLength)
  if (header.length < 30 || hv.getUint32(0, true) !== LFH_SIG) throw new ZipEntryError("corrupt")
  const dataStart = entry.localHeaderOffset + 30 + hv.getUint16(26, true) + hv.getUint16(28, true)
  const dataEnd = dataStart + entry.compressedSize
  if (dataEnd > blob.size) throw new ZipEntryError("corrupt")
  const raw = blob.slice(dataStart, dataEnd)

  if (entry.method === 0) {
    // 非圧縮（STORE）でも、宣言した展開後サイズと実体のサイズが違うものは壊れた項目として扱う（review）。
    if (entry.compressedSize !== entry.uncompressedSize) throw new ZipEntryError("corrupt")
    if (entry.compressedSize > maxBytes) throw new ZipEntryError("too_large")
    if (entry.compressedSize > budget.remaining) throw new ZipLimitError("total_exceeded")
    budget.remaining -= entry.compressedSize
    return new Uint8Array(await raw.arrayBuffer())
  }

  const ratioCap = Math.max(entry.compressedSize, 1) * ZIP_MAX_RATIO
  const reader = raw.stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      let next: ReadableStreamReadResult<Uint8Array>
      try {
        next = await reader.read()
      } catch {
        throw new ZipEntryError("corrupt")
      }
      if (next.done) break
      size += next.value.byteLength
      if (size > ratioCap && size > 65_536) throw new ZipLimitError("ratio_exceeded")
      if (size > budget.remaining) throw new ZipLimitError("total_exceeded")
      if (size > maxBytes) throw new ZipEntryError("too_large")
      chunks.push(next.value)
    }
  } catch (error) {
    await reader.cancel().catch(() => undefined)
    throw error
  }
  if (size !== entry.uncompressedSize) throw new ZipEntryError("corrupt")
  budget.remaining -= size
  const out = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.byteLength
  }
  return out
}
