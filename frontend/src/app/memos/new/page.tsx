import { redirect } from "next/navigation"

// クイックメモは一覧と同じ画面で入力・確認できるように統一する。
export default function NewMemoPage() {
  redirect("/memos")
}
