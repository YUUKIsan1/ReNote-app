import { sniffImageMime, type ImportImage } from "./obsidian-images.ts"

/**
 * 保存前にブラウザで画像を縮小する（Supabase 無料枠の容量・転送量を抑える）。
 * - 長辺 1600px まで縮め、WebP（品質 0.8）に変換する。保存名は内容のハッシュのまま、拡張子は .webp。
 * - GIF・アニメーション WebP・APNG はそのまま保存する（変換しない）。理由: canvas に描くと1コマ目だけになり、
 *   アニメーションが黙って失われる（内容が変わる）。容量は利用者ごとの上限で抑えるので、元のまま残す方が安全。
 * - 変換できない・WebP で書き出せない（Safari の古い版など）・小さくならないときは元の画像を使う。
 */
export const IMAGE_SHRINK = { maxEdge: 1600, quality: 0.8 } as const

export function fitWithin(width: number, height: number, maxEdge: number): { width: number; height: number } {
  const edge = Math.max(width, height)
  if (!(edge > maxEdge)) return { width, height }
  const scale = maxEdge / edge
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) }
}

/** 画像を WebP に書き出す。できなければ null。resized は縮小したかどうか。 */
export type WebpEncoder = (image: ImportImage) => Promise<{ bytes: Uint8Array; resized: boolean } | null>

function ascii(bytes: Uint8Array, at: number, length: number) {
  return String.fromCharCode(...bytes.subarray(at, at + length))
}

/** アニメーション WebP（VP8X のアニメーションフラグ、または ANIM / ANMF チャンク）。 */
export function isAnimatedWebp(bytes: Uint8Array): boolean {
  if (bytes.length < 16 || ascii(bytes, 0, 4) !== "RIFF" || ascii(bytes, 8, 4) !== "WEBP") return false
  let p = 12
  while (p + 8 <= bytes.length) {
    const type = ascii(bytes, p, 4)
    const size = (bytes[p + 4] | (bytes[p + 5] << 8) | (bytes[p + 6] << 16) | (bytes[p + 7] << 24)) >>> 0
    if (type === "VP8X" && p + 8 < bytes.length && (bytes[p + 8] & 0x02) !== 0) return true
    if (type === "ANIM" || type === "ANMF") return true
    p += 8 + size + (size % 2)
  }
  return false
}

/** APNG（IDAT より前に acTL チャンクがある PNG）。 */
export function isAnimatedPng(bytes: Uint8Array): boolean {
  if (bytes.length < 16) return false
  let p = 8
  while (p + 8 <= bytes.length) {
    const size = ((bytes[p] << 24) | (bytes[p + 1] << 16) | (bytes[p + 2] << 8) | bytes[p + 3]) >>> 0
    const type = ascii(bytes, p + 4, 4)
    if (type === "acTL") return true
    if (type === "IDAT" || type === "IEND") return false
    p += 12 + size
  }
  return false
}

/** アニメーションする画像（変換すると1コマ目だけになるもの）。 */
export function isAnimatedImage(image: ImportImage): boolean {
  if (image.mime === "image/gif") return true
  if (image.mime === "image/webp") return isAnimatedWebp(image.bytes)
  if (image.mime === "image/png") return isAnimatedPng(image.bytes)
  return false
}

export async function shrinkImportImage(image: ImportImage, encode: WebpEncoder): Promise<ImportImage> {
  // GIF・アニメーション WebP・APNG は変換しない（review: 1コマ目だけにならないように）。
  if (isAnimatedImage(image)) return image
  try {
    const encoded = await encode(image)
    if (!encoded || sniffImageMime(encoded.bytes) !== "image/webp") return image
    // 縮小していないのに元より大きくなるなら、元のまま（すでに小さい WebP・PNG など）。
    if (!encoded.resized && encoded.bytes.byteLength >= image.bytes.byteLength) return image
    return { path: image.path, bytes: encoded.bytes, mime: "image/webp" }
  } catch {
    return image
  }
}

export async function shrinkImportImages(
  images: readonly ImportImage[],
  encode: WebpEncoder,
  onProgress?: (done: number) => void,
): Promise<ImportImage[]> {
  const out: ImportImage[] = []
  for (const image of images) {
    out.push(await shrinkImportImage(image, encode))
    onProgress?.(out.length)
  }
  return out
}

/** ブラウザの canvas で WebP に書き出す。 */
export const browserWebpEncoder: WebpEncoder = async (image) => {
  if (typeof createImageBitmap !== "function") return null
  const bitmap = await createImageBitmap(new Blob([image.bytes.slice().buffer], { type: image.mime }))
  try {
    const size = fitWithin(bitmap.width, bitmap.height, IMAGE_SHRINK.maxEdge)
    const resized = size.width !== bitmap.width || size.height !== bitmap.height
    let blob: Blob | null = null
    if (typeof OffscreenCanvas === "function") {
      const canvas = new OffscreenCanvas(size.width, size.height)
      const context = canvas.getContext("2d")
      if (!context) return null
      context.drawImage(bitmap, 0, 0, size.width, size.height)
      blob = await canvas.convertToBlob({ type: "image/webp", quality: IMAGE_SHRINK.quality })
    } else if (typeof document !== "undefined") {
      const canvas = document.createElement("canvas")
      canvas.width = size.width
      canvas.height = size.height
      const context = canvas.getContext("2d")
      if (!context) return null
      context.drawImage(bitmap, 0, 0, size.width, size.height)
      blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/webp", IMAGE_SHRINK.quality))
    }
    // WebP で書き出せないブラウザは PNG になる。そのときは元の画像を使う。
    if (!blob || blob.type !== "image/webp") return null
    return { bytes: new Uint8Array(await blob.arrayBuffer()), resized }
  } finally {
    bitmap.close()
  }
}
