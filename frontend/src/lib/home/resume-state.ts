// Home の「続きから」の表示状態（）。続きがないときは空の表示にして、Project 作成へ案内する。
// お知らせを閉じたかどうかには関係なく、続きの件数だけで決める。
export type ResumeViewState = "error" | "loading" | "empty" | "list"

export const RESUME_EMPTY_MESSAGE = "まだ続きはありません"
export const RESUME_EMPTY_ACTION_LABEL = "プロジェクトをつくる"
// 既存の Project 一覧（作成ボタン・Project が無いときの作成画面）へ移動する。
export const RESUME_EMPTY_ACTION_HREF = "/projects"

export function resumeViewState({
  loading,
  loadError,
  itemCount,
}: {
  loading: boolean
  loadError: string | null
  itemCount: number | null
}): ResumeViewState {
  if (loadError) return "error"
  if (loading) return "loading"
  if (!itemCount) return "empty"
  return "list"
}
