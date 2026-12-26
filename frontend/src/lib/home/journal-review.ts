import type { JournalReview } from "@/lib/api/journal-entries"
import type { CreateDocumentInput } from "@/types/document"
import { formatFocusDuration } from "../me/overview.ts"

export function projectGroups(tasks: JournalReview["tasks"]) {
  const groups = new Map(tasks.by_project.map(project => [project.project_id, {
    ...project, items: [] as typeof tasks.items,
  }]))
  for (const item of tasks.items) groups.get(item.project_id)?.items.push(item)
  return [...groups.values()]
}

function heading(text: string) {
  return text.replace(/\s+/g, " ").trim().replace(/[\\`*_{}[\]<>#|~]/g, "\\$&")
}

export function reviewDraft({ period, from, to, tasks, focus, journal, documents }: JournalReview): CreateDocumentInput {
  const title = period === "week" ? `週次ふりかえり（${from} 〜 ${to}）` : `月次ふりかえり（${from.slice(0, 7)}）`
  const lines = [
    "## 活動サマリー", "",
    `- 期間　${from} 〜 ${to}（日本時間）`,
    `- 完了タスク　${tasks.completed_count}件`,
    `- 集中時間　${formatFocusDuration(focus.total_seconds)}`,
    `- 記録　${journal.recorded_day_count}日・${journal.entry_count}件`,
    `- ドキュメント　作成 ${documents.created_count}件・更新 ${documents.updated_count}件`,
    "", "## 完了したタスク", "",
  ]
  if (!tasks.completed_count) lines.push("完了したタスクはありません。")
  if (tasks.truncated) lines.push(`直近${tasks.items.length}件を掲載しています。`, "")
  for (const project of projectGroups(tasks)) {
    lines.push(`### ${heading(project.project_name)}（${project.completed_count}件）`, "")
    for (const task of project.items) lines.push(`- ${task.completed_on}　${heading(task.title)}`)
    lines.push("")
  }
  lines.push("", "## ジャーナル", "")
  if (!journal.entry_count) lines.push("記録はありません。")
  for (const entry of journal.items) lines.push(`- ${entry.entry_date}　${heading(entry.title) || "無題の記録"}`)
  return { title, document_type: "review", excerpt: lines.join("\n") }
}
