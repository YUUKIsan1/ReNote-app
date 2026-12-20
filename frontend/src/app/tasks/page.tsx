import { Suspense } from "react"
import { TaskListClient } from "@/components/tasks/TaskListClient"

export default function TasksPage() {
  return (
    <Suspense fallback={<TasksPageFallback />}>
      <TaskListClient />
    </Suspense>
  )
}

function TasksPageFallback() {
  return (
    <div className="mx-auto w-full max-w-[1180px] px-5 py-6 md:px-8">
      <div className="h-40 rounded-lg border border-border-default bg-card" />
      <div className="mt-5 space-y-3">
        {[0, 1, 2].map((item) => (
          <div className="h-36 rounded-lg border border-border-default bg-card" key={item} />
        ))}
      </div>
    </div>
  )
}
