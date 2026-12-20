"use client"

import { useCallback } from "react"
import { useRouter } from "next/navigation"
import { TaskDetailClient } from "@/components/tasks/TaskDetailClient"
import { TaskDetailDialog } from "@/components/tasks/TaskDetailDialog"

export function TaskPeek({
  closeHref,
  taskId,
}: {
  closeHref: string
  taskId: string
}) {
  const router = useRouter()
  const closePeek = useCallback(() => {
    router.replace(closeHref, { scroll: false })
  }, [closeHref, router])

  return (
    <TaskDetailDialog
      appearance="task"
      onClose={closePeek}
      presentation="modal"
      returnFocusSelector={`[data-task-peek-trigger="${taskId}"]`}
      size="wide"
      title="タスク詳細"
    >
      <TaskDetailClient presentation="popup" taskId={taskId} onClose={closePeek} />
    </TaskDetailDialog>
  )
}
