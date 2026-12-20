import type { ProjectStatusOption, Task } from "@/types/task"

type StatusSelectTask = Pick<Task, "status" | "status_option">

/**
 * Task詳細のステータス select に出す値。
 * Project固有の選択肢があるのに Task 側の status_option が空（または別の選択肢）のとき、
 * select が先頭の選択肢を「選択済み」に見せると、その選択肢を選んでも change が起きず保存されない。
 * 選択肢 → 同じ canonical_status の先頭 → どれも無ければ空（プレースホルダー）の順で決める。
 */
export function taskStatusSelectValue(task: StatusSelectTask, options: ProjectStatusOption[]) {
  if (options.length === 0) return task.status

  const current = task.status_option ? options.find((option) => option.id === task.status_option?.id) : undefined
  if (current?.canonical_status === task.status) return current.id

  return options.find((option) => option.canonical_status === task.status)?.id ?? ""
}
