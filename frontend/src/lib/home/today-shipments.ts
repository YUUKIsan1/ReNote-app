import type { DocumentItem, DocumentKind } from "../../types/document"
import { isPostsEnabled } from "../launch-flags.ts"
import { tokyoDateKey } from "../me/overview.ts"

export type TodayShipmentRow = {
  id: string
  title: string
  kindLabel: string
  href: string
  document_kind: DocumentKind
}

export function shipOnDateKey(shipOn: string | null | undefined): string | null {
  if (!shipOn) return null
  const trimmed = shipOn.trim()
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed
  const parsed = new Date(trimmed)
  if (Number.isNaN(parsed.getTime())) return null
  return tokyoDateKey(parsed)
}

export function isShipOnToday(shipOn: string | null | undefined, now = new Date()): boolean {
  const key = shipOnDateKey(shipOn)
  if (!key) return false
  return key === tokyoDateKey(now)
}

export function documentKindLabel(kind: DocumentKind): string {
  return kind === "post" ? "投稿" : "ドキュメント"
}

export function documentHref(document: Pick<DocumentItem, "id" | "document_kind">): string {
  return `/documents/${document.id}`
}

export function filterTodayShipments(documents: DocumentItem[], now = new Date()): TodayShipmentRow[] {
  const postsEnabled = isPostsEnabled()
  return documents
    .filter((document) => (postsEnabled || document.document_kind !== "post") && isShipOnToday(document.ship_on, now))
    .map((document) => ({
      id: document.id,
      title: document.title,
      kindLabel: documentKindLabel(document.document_kind),
      href: documentHref(document),
      document_kind: document.document_kind,
    }))
    .sort((left, right) => left.title.localeCompare(right.title, "ja"))
}
