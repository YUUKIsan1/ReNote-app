/**
 * 第1段 PR1: Obsidian 記法（wiki リンク・埋め込み・callout）を表示するための remark プラグイン。
 * ライブラリは足さず、mdast の text ノードと blockquote だけを書き換える。
 * - 生の HTML は作らない。出すのは link / image / span / aside 相当の mdast ノードだけ。
 * - リンク先の URL はユーザー入力から組み立てず、差し込みの resolver が返した値だけを使う。
 *   resolver の戻り値もアプリ内パス（/documents/<数字>）か https の画像だけを受け付ける。
 * - 双方向同期や書き戻しはしない（表示だけ）。
 */

export type WikiTarget = {
  /** `[[note#見出し|別名]]` の note 部分（前後の空白を除いたもの）。 */
  note: string
  heading?: string
  alias?: string
  embed: boolean
}

export type ObsidianSyntaxOptions = {
  /** note をアプリ内の Document のパスに解決する。見つからなければ null。 */
  resolveNote?: (target: WikiTarget) => string | null | undefined
  /** `![[画像]]` を https の画像 URL に解決する。見つからなければ null。 */
  resolveImage?: (target: WikiTarget) => string | null | undefined
}

/**
 * Document（非公開の knowledge）の編集プレビューと詳細で使う設定。
 * PR1 ではリンク先を解決しない（PR2 で本人の Document の索引から解決する）ので、未解決の表示になる。
 * 参照を固定して MarkdownContent の useMemo を効かせる。
 */
export const DOCUMENT_OBSIDIAN_SYNTAX: ObsidianSyntaxOptions = Object.freeze({})

export const WIKI_TARGET_MAX_LENGTH = 200
const IMAGE_EXTENSIONS = /\.(png|jpe?g|gif|webp)$/i
const WIKI_PATTERN = /(!?)\[\[([^\[\]\n]{1,200})\]\]/g
const INTERNAL_DOCUMENT_PATH = /^\/documents\/\d+$/
const CALLOUT_HEAD = /^\[!([A-Za-z][A-Za-z0-9-]{0,23})\]([+-]?)[ \t]*([^\n]*)(?:\n|$)/

export const CALLOUT_LABELS: Record<string, string> = {
  note: "メモ",
  info: "情報",
  tip: "ヒント",
  hint: "ヒント",
  important: "重要",
  success: "完了",
  check: "完了",
  done: "完了",
  question: "質問",
  help: "質問",
  faq: "質問",
  warning: "注意",
  caution: "注意",
  attention: "注意",
  failure: "失敗",
  fail: "失敗",
  missing: "失敗",
  danger: "危険",
  error: "エラー",
  bug: "バグ",
  example: "例",
  quote: "引用",
  cite: "引用",
  abstract: "要約",
  summary: "要約",
  tldr: "要約",
  todo: "やること",
}

/** 色分けの系統。知らない種類は note と同じ見た目にする。 */
export type CalloutTone = "note" | "tip" | "warning" | "danger" | "quote"

export function calloutTone(type: string): CalloutTone {
  switch (type) {
    case "tip": case "hint": case "important": case "success": case "check": case "done":
      return "tip"
    case "warning": case "caution": case "attention": case "question": case "help": case "faq":
      return "warning"
    case "failure": case "fail": case "missing": case "danger": case "error": case "bug":
      return "danger"
    case "quote": case "cite":
      return "quote"
    default:
      return "note"
  }
}

const TONE_CLASS: Record<CalloutTone, string> = {
  note: "border-brand/50 bg-brand/5",
  tip: "border-emerald-500/50 bg-emerald-500/5",
  warning: "border-amber-500/60 bg-amber-500/5",
  danger: "border-red-500/60 bg-red-500/5",
  quote: "border-border-default bg-hover",
}

export function parseWikiTarget(inner: string, embed: boolean): WikiTarget | null {
  if (inner.length > WIKI_TARGET_MAX_LENGTH) return null
  const pipe = inner.indexOf("|")
  const rawTarget = pipe >= 0 ? inner.slice(0, pipe) : inner
  const alias = pipe >= 0 ? inner.slice(pipe + 1).trim() : ""
  const hash = rawTarget.indexOf("#")
  const note = (hash >= 0 ? rawTarget.slice(0, hash) : rawTarget).trim()
  const heading = hash >= 0 ? rawTarget.slice(hash + 1).trim() : ""
  if (!note && !heading) return null
  return {
    note,
    ...(heading ? { heading } : {}),
    ...(alias ? { alias } : {}),
    embed,
  }
}

/** 画面に出す文字。別名 → 「ノート > 見出し」 → ノート の順。 */
export function wikiLabel(target: WikiTarget) {
  if (target.alias) return target.alias
  if (target.heading) return target.note ? `${target.note} > ${target.heading}` : target.heading
  return target.note
}

export function isImageTarget(target: WikiTarget) {
  return IMAGE_EXTENSIONS.test(target.note)
}

function safeNoteHref(value: string | null | undefined) {
  return typeof value === "string" && INTERNAL_DOCUMENT_PATH.test(value) ? value : null
}

function safeImageSrc(value: string | null | undefined) {
  if (typeof value !== "string") return null
  try {
    const url = new URL(value)
    return url.protocol === "https:" ? url.toString() : null
  } catch {
    return null
  }
}

type MdNode = {
  type: string
  value?: string
  url?: string
  alt?: string
  title?: string | null
  children?: MdNode[]
  data?: { hName?: string; hProperties?: Record<string, unknown> }
}

function textNode(value: string): MdNode {
  return { type: "text", value }
}

function chip(label: string, kind: string, className: string, title: string): MdNode {
  return {
    type: "obsidianChip",
    children: [textNode(label)],
    data: { hName: "span", hProperties: { className, "data-wiki": kind, title } },
  }
}

const UNRESOLVED_CLASS = "cursor-default [overflow-wrap:anywhere] text-text-primary underline decoration-dotted decoration-text-muted underline-offset-2"
// review: inline-flex だと直接のテキストが匿名 flex item になり折り返せない（375px で横にはみ出す）。
// inline-block + overflow-wrap:anywhere で、長いファイル名・ノート名も省略せず画面内で折り返す。
export const EMBED_CLASS =
  "inline-block max-w-full min-w-0 break-words [overflow-wrap:anywhere] rounded border border-border-default bg-hover px-1.5 py-0.5 align-baseline text-text-muted"

function wikiNode(target: WikiTarget, options: ObsidianSyntaxOptions): MdNode {
  const label = wikiLabel(target)
  if (target.embed && isImageTarget(target)) {
    const src = safeImageSrc(options.resolveImage?.(target))
    if (src) return { type: "image", url: src, alt: target.alias ?? target.note, title: null }
    return chip(`画像: ${target.note}（未取り込み）`, "image-missing", EMBED_CLASS, target.note)
  }
  const href = target.note ? safeNoteHref(options.resolveNote?.(target)) : null
  if (target.embed) {
    const embedLabel = `埋め込み: ${label}`
    if (href) return { type: "link", url: href, title: null, children: [textNode(embedLabel)] }
    return chip(embedLabel, "embed-unresolved", EMBED_CLASS, "リンク先のドキュメントが見つかりません")
  }
  if (href) return { type: "link", url: href, title: null, children: [textNode(label)] }
  return chip(label, "unresolved", UNRESOLVED_CLASS, "リンク先のドキュメントが見つかりません")
}

export function splitWikiText(value: string, options: ObsidianSyntaxOptions): MdNode[] | null {
  WIKI_PATTERN.lastIndex = 0
  const out: MdNode[] = []
  let last = 0
  let match: RegExpExecArray | null
  while ((match = WIKI_PATTERN.exec(value))) {
    const target = parseWikiTarget(match[2], match[1] === "!")
    if (!target) continue
    if (match.index > last) out.push(textNode(value.slice(last, match.index)))
    out.push(wikiNode(target, options))
    last = match.index + match[0].length
  }
  if (out.length === 0) return null
  if (last < value.length) out.push(textNode(value.slice(last)))
  return out
}

/** リンク・画像の中（すでにリンクになっている文字）は書き換えない。code は text ノードではないので対象外。 */
const SKIP_PARENTS = new Set(["link", "linkReference", "image", "imageReference", "obsidianChip"])

function transformWiki(node: MdNode, options: ObsidianSyntaxOptions) {
  if (!node.children || SKIP_PARENTS.has(node.type)) return
  const next: MdNode[] = []
  let changed = false
  for (const child of node.children) {
    if (child.type === "text" && typeof child.value === "string" && child.value.includes("[[")) {
      const replaced = splitWikiText(child.value, options)
      if (replaced) {
        next.push(...replaced)
        changed = true
        continue
      }
    }
    transformWiki(child, options)
    next.push(child)
  }
  if (changed) node.children = next
}

function transformCallout(node: MdNode) {
  const first = node.children?.[0]
  const head = first?.type === "paragraph" ? first.children?.[0] : undefined
  if (!first || !head || head.type !== "text" || typeof head.value !== "string") return
  const match = CALLOUT_HEAD.exec(head.value)
  if (!match) return
  const type = match[1].toLowerCase()
  const tone = calloutTone(type)
  const title = match[3].trim() || (Object.hasOwn(CALLOUT_LABELS, type) ? CALLOUT_LABELS[type] : "メモ")
  const rest = head.value.slice(match[0].length)
  if (rest) head.value = rest
  else first.children = first.children!.slice(1)
  const bodyChildren = (node.children ?? []).filter(
    (child) => !(child === first && (child.children?.length ?? 0) === 0),
  )
  const titleNode: MdNode = {
    type: "obsidianCalloutTitle",
    children: [textNode(title)],
    data: {
      hName: "div",
      hProperties: { className: "mb-1 font-semibold text-text-primary", "data-callout-title": "" },
    },
  }
  node.children = [titleNode, ...bodyChildren]
  node.data = {
    hName: "aside",
    hProperties: {
      className: `my-3 rounded-md border-l-4 px-3 py-2 [&>p:nth-child(2)]:mt-0 ${TONE_CLASS[tone]}`,
      "data-callout": type,
      ...(match[2] ? { "data-callout-fold": match[2] === "-" ? "closed" : "open" } : {}),
    },
  }
}

function walkCallouts(node: MdNode) {
  for (const child of node.children ?? []) {
    walkCallouts(child)
    if (child.type === "blockquote") transformCallout(child)
  }
}

/** react-markdown の remarkPlugins に `[remarkObsidianSyntax, options]` で渡す。 */
export function remarkObsidianSyntax(options: ObsidianSyntaxOptions = {}) {
  return (tree: MdNode) => {
    walkCallouts(tree)
    transformWiki(tree, options)
  }
}
