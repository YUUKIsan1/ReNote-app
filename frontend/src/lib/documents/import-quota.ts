import type { ImportImage } from "./obsidian-images.ts"
import type { ImportSkip } from "./obsidian-import.ts"

/**
 * 利用者ごとの取り込みの上限（Supabase 無料枠に収めるための暫定値）。
 * サーバーが強制する（本文: Workers の取り込み API、画像: Storage の RLS）。ここは表示と事前の振り分け用で、
 * 値は workers-api/src/import-quota.ts と workers-api/sql/storage/supabase_document_images.sql に合わせる。
 * サブスクで上限を外すときは、サーバーが limit_bytes: null を返す（このファイルは null を「上限なし」と扱う）。
 */
export const IMPORT_QUOTA_FREE = { markdownBytes: 5 * 1_048_576, imageBytes: 20 * 1_048_576 } as const

export type ImportQuota = {
  markdown: { usedBytes: number; limitBytes: number | null }
  /** usedBytes が null は使用量が読めない（上限は Storage が強制する）。 */
  images: { usedBytes: number | null; limitBytes: number | null }
}

type QuotaPart = { usedBytes: number | null; limitBytes: number | null }

/** null は「上限なし」または「使用量が分からない」。 */
export function remainingBytes(part: QuotaPart): number | null {
  if (part.limitBytes === null || part.usedBytes === null) return null
  return Math.max(0, part.limitBytes - part.usedBytes)
}

export function formatMegabytes(bytes: number): string {
  const mb = bytes / 1_048_576
  return mb >= 10 ? `${Math.floor(mb)}MB` : `${(Math.floor(mb * 10) / 10).toFixed(1)}MB`
}

/** 「本文 残り 4.2MB / 5MB」のような表示。上限なしなら「本文 上限なし」。 */
export function describeRemaining(label: string, part: QuotaPart): string {
  if (part.limitBytes === null) return `${label} 上限なし`
  const remaining = remainingBytes(part)
  if (remaining === null) return `${label} 使用量を確認できません（上限 ${formatMegabytes(part.limitBytes)}）`
  return `${label} 残り ${formatMegabytes(remaining)} / ${formatMegabytes(part.limitBytes)}`
}

/**
 * 画像を残り容量に収まる分だけ選ぶ（順番どおり。入らないものは image_quota_exceeded）。
 * サーバー（RLS）も強制するので、ここは無駄な送信を減らすため。使用量が分からないときは振り分けない。
 */
export function fitImagesToQuota(
  images: readonly ImportImage[],
  quota: ImportQuota["images"],
): { images: ImportImage[]; skipped: ImportSkip[] } {
  const remaining = remainingBytes(quota)
  if (remaining === null) return { images: [...images], skipped: [] }
  const kept: ImportImage[] = []
  const skipped: ImportSkip[] = []
  let used = 0
  for (const image of images) {
    if (used + image.bytes.byteLength > remaining) {
      skipped.push({ path: image.path, reason: "image_quota_exceeded" })
      continue
    }
    used += image.bytes.byteLength
    kept.push(image)
  }
  return { images: kept, skipped }
}
