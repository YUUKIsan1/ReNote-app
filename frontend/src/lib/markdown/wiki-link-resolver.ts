import type { ObsidianSyntaxOptions, WikiTarget } from "./obsidian-syntax.ts"

/**
 * [[wiki リンク]] を本人の Document に解決する（純粋関数）。
 * 照合の順: パス（Obsidian 取り込み時の相対パス）→ ファイル名 → タイトル → 別名（frontmatter の aliases）。
 * - 比較は NFC 正規化 + 大文字小文字を区別しない。末尾の `.md` は無視。
 * - 候補が複数: 同じフォルダ → Vault のルートに近い順。それでも1件に決まらなければ未解決。
 */
export type DocumentLinkEntry = {
  id: string
  title: string
  /** Obsidian 取り込み時の Vault 内の相対パス（例: `仕事/会議.md`）。それ以外の Document は null。 */
  path: string | null
  /** 取り込み時の frontmatter `aliases`（）。 */
  aliases?: string[]
}

export function normalizeLinkKey(value: string) {
  return value
    .normalize("NFC")
    .replace(/\\/g, "/")
    .replace(/^\/+|\/+$/g, "")
    .replace(/\.md$/i, "")
    .trim()
    .toLowerCase()
}

type Prepared = {
  id: string
  pathKey: string | null
  nameKey: string | null
  titleKey: string
  aliasKeys: string[]
  folderKey: string
  depth: number
}

function folderOf(pathKey: string | null) {
  if (!pathKey) return ""
  const slash = pathKey.lastIndexOf("/")
  return slash >= 0 ? pathKey.slice(0, slash) : ""
}

function prepare(entry: DocumentLinkEntry): Prepared | null {
  if (!/^\d+$/.test(entry.id)) return null
  const pathKey = entry.path ? normalizeLinkKey(entry.path) || null : null
  const nameKey = pathKey ? pathKey.slice(pathKey.lastIndexOf("/") + 1) : null
  return {
    id: entry.id,
    pathKey,
    nameKey,
    titleKey: normalizeLinkKey(entry.title),
    aliasKeys: Array.isArray(entry.aliases)
      ? entry.aliases.filter((a) => typeof a === "string").map(normalizeLinkKey).filter(Boolean)
      : [],
    folderKey: folderOf(pathKey),
    depth: pathKey ? pathKey.split("/").length - 1 : 0,
  }
}

function pickOne(candidates: Prepared[], sourceFolder: string): Prepared | null {
  const unique = [...new Map(candidates.map((c) => [c.id, c])).values()]
  if (unique.length <= 1) return unique[0] ?? null
  const sameFolder = unique.filter((c) => c.pathKey !== null && c.folderKey === sourceFolder)
  if (sameFolder.length === 1) return sameFolder[0]
  if (sameFolder.length > 1) return null
  const minDepth = Math.min(...unique.map((c) => c.depth))
  const shallowest = unique.filter((c) => c.depth === minDepth)
  return shallowest.length === 1 ? shallowest[0] : null
}

export function resolveWikiNote(
  entries: readonly DocumentLinkEntry[],
  note: string,
  sourcePath: string | null = null,
): string | null {
  const key = normalizeLinkKey(note)
  if (!key) return null
  const prepared = entries.map(prepare).filter((p): p is Prepared => p !== null)
  const sourceFolder = folderOf(sourcePath ? normalizeLinkKey(sourcePath) : null)

  if (key.includes("/")) {
    const exact = prepared.filter((p) => p.pathKey === key)
    if (exact.length > 0) return pickOne(exact, sourceFolder)?.id ?? null
    const suffix = prepared.filter((p) => p.pathKey?.endsWith(`/${key}`))
    return pickOne(suffix, sourceFolder)?.id ?? null
  }

  const byName = prepared.filter((p) => p.nameKey === key)
  if (byName.length > 0) return pickOne(byName, sourceFolder)?.id ?? null
  const byTitle = prepared.filter((p) => p.titleKey === key)
  if (byTitle.length > 0) return pickOne(byTitle, sourceFolder)?.id ?? null
  const byAlias = prepared.filter((p) => p.aliasKeys.includes(key))
  return pickOne(byAlias, sourceFolder)?.id ?? null
}

/** MarkdownContent の `obsidian` に渡す設定を作る。 */
export function createWikiLinkOptions(
  entries: readonly DocumentLinkEntry[],
  sourcePath: string | null = null,
): ObsidianSyntaxOptions {
  const cache = new Map<string, string | null>()
  return {
    resolveNote: (target: WikiTarget) => {
      if (!cache.has(target.note)) cache.set(target.note, resolveWikiNote(entries, target.note, sourcePath))
      const id = cache.get(target.note)
      return id ? `/documents/${id}` : null
    },
  }
}
