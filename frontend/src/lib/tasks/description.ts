import type { Task } from "@/types/task"

export function taskDescriptionDraft(task: Pick<Task, "description" | "objective" | "source_memo" | "source_memo_text">): string {
  return (
    task.description?.trim() ||
    task.objective?.trim() ||
    task.source_memo?.memo_text?.trim() ||
    task.source_memo_text?.trim() ||
    ""
  )
}
