export type NotFoundEscape = {
  href: "/" | "/projects"
  label: string
}

/** Escape routes shown on the app-wide 404 page. */
export const NOT_FOUND_ESCAPES: NotFoundEscape[] = [
  { href: "/", label: "ホームへ" },
  { href: "/projects", label: "プロジェクト一覧へ" },
]
