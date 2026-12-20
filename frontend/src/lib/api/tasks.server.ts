import { serverApiFetch } from "@/lib/api/server"
import type { Task } from "@/types/task"

export async function fetchTaskServer(id: string): Promise<Task> {
  const data = await serverApiFetch<{ task: Task }>(`/api/v1/tasks/${id}`, {
    cache: "no-store",
  })

  return data.task
}
