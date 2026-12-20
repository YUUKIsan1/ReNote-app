export function projectLoadErrorMessage(error: unknown): string {
  if (error && typeof error === "object" && "status" in error && error.status === 404) {
    return "プロジェクトが見つかりません。削除済みか、アクセス権がない可能性があります。"
  }

  return "プロジェクトを読み込めませんでした。通信状態を確認して、もう一度お試しください。"
}

export type ProjectLoadErrorEscape = {
  href: "/" | "/projects"
  label: string
}

/** Escape routes shown when a Project cannot be opened. */
export const PROJECT_LOAD_ERROR_ESCAPES: ProjectLoadErrorEscape[] = [
  { href: "/projects", label: "プロジェクト一覧へ" },
  { href: "/", label: "ホームへ" },
]
