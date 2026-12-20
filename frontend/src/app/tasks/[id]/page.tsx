import { Suspense } from "react"
import { TaskDetailClient } from "@/components/tasks/TaskDetailClient"
import { ServerApiException } from "@/lib/api/server"
import { fetchTaskServer } from "@/lib/api/tasks.server"
import { notFound } from "next/navigation"

export default async function TaskDetailPage({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  const { id } = await params
  const task = await fetchTaskServer(id).catch((error: unknown) => {
    if (error instanceof ServerApiException && error.status === 404) {
      notFound()
    }

    throw error
  })

  // Segment loading.tsx covers the server fetch wait. This Suspense is only for useSearchParams.
  return (
    <Suspense fallback={null}>
      <TaskDetailClient initialTask={task} taskId={id} />
    </Suspense>
  )
}
