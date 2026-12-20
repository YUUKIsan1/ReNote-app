/**
 * （親 ）: モバイルの閲覧モードの判定ロジック（DOM に依存しない部分）。
 */

/** これだけ動いたら、ヘッダーと Bottom Nav の表示を切り替える（細かい揺れでは切り替えない）。 */
export const CHROME_SCROLL_DELTA = 12
/** ページ上部ではヘッダーを常に出す。 */
export const CHROME_TOP_ZONE = 56

export function nextChromeHidden(previousHidden: boolean, previousY: number, y: number) {
  if (y <= CHROME_TOP_ZONE) return false
  const delta = y - previousY
  if (Math.abs(delta) < CHROME_SCROLL_DELTA) return previousHidden
  return delta > 0
}

/** 目次を出す「長い文書」の条件: 見出しが3つ以上、かつ本文が 1,500 文字以上。 */
export const TOC_MIN_HEADINGS = 3
export const TOC_MIN_BODY_LENGTH = 1500

export function shouldShowToc(headingCount: number, bodyLength: number) {
  return headingCount >= TOC_MIN_HEADINGS && bodyLength >= TOC_MIN_BODY_LENGTH
}

export type TocEntry = { id: string; level: number; text: string }

/** 描画済みの見出しから目次を作る。id がなければ順番から振る（本文の描画は変えない）。 */
export function buildTocEntries(
  headings: Array<{ id: string; tagName: string; textContent: string | null }>,
  idPrefix = "reading-heading",
): TocEntry[] {
  return headings
    .map((heading, index) => ({
      id: heading.id || `${idPrefix}-${index + 1}`,
      level: Number(heading.tagName.replace(/^h/i, "")) || 2,
      text: (heading.textContent ?? "").replace(/\s+/g, " ").trim(),
    }))
    .filter((entry) => entry.text.length > 0)
}

/** 目次から見出しへ移るときのスクロール。reduced motion ではアニメーションしない。 */
export function tocScrollBehavior(reducedMotion: boolean): ScrollBehavior {
  return reducedMotion ? "auto" : "smooth"
}
