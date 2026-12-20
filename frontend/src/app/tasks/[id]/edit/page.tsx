import { EditTaskClient } from "@/components/tasks/EditTaskClient"
import { fetchTaskServer } from "@/lib/api/tasks.server"

export default async function EditTaskPage({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  const { id } = await params
  const task = await fetchTaskServer(id).catch((error: unknown) => {
    console.error("[tasks] failed to fetch task for edit", error)
    return undefined
  })

  return <EditTaskClient initialTask={task} taskId={id} />
}
