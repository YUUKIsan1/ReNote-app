"use client"

import { Suspense, useEffect, type ReactNode } from "react"
import dynamic from "next/dynamic"
import { usePathname, useRouter, useSearchParams } from "next/navigation"

const TaskDetailClient = dynamic(
  () => import("@/components/tasks/TaskDetailClient").then((mod) => mod.TaskDetailClient),
  { ssr: false },
)
const TaskDetailDialog = dynamic(
  () => import("@/components/tasks/TaskDetailDialog").then((mod) => mod.TaskDetailDialog),
  { ssr: false },
)

function taskIdFromHref(href: string) {
  const url = new URL(href, window.location.href)
  const match = url.pathname.match(/^\/tasks\/([^/]+)$/)
  return match && url.origin === window.location.origin ? decodeURIComponent(match[1]) : null
}

export function TaskPopupProvider({ children }: { children: ReactNode }) {
  const pathname = usePathname()
  const router = useRouter()

  useEffect(() => {
    function handleDocumentClick(event: MouseEvent) {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
      const target = event.target
      if (!(target instanceof Element)) return

      const link = target.closest<HTMLAnchorElement>('a[href]')
      if (!link || link.target || link.hasAttribute("download") || link.dataset.taskPopup === "false") return

      const nextTaskId = taskIdFromHref(link.href)
      if (!nextTaskId) return

      event.preventDefault()
      const currentUrl = new URL(window.location.href)
      currentUrl.searchParams.set("task", nextTaskId)
      router.push(`${pathname}${currentUrl.search}${currentUrl.hash}`, { scroll: false })
    }

    // Capture before Next.js Link prevents the browser navigation in its own click handler.
    document.addEventListener("click", handleDocumentClick, true)
    return () => document.removeEventListener("click", handleDocumentClick, true)
  }, [pathname, router])

  return (
    <>
      {children}
      <Suspense fallback={null}>
        <TaskPopup />
      </Suspense>
    </>
  )
}

function TaskPopup() {
  const pathname = usePathname()
  const router = useRouter()
  const searchParams = useSearchParams()
  const taskId = searchParams.get("task")

  function closeTask() {
    const params = new URLSearchParams(searchParams.toString())
    params.delete("task")
    const query = params.toString()
    router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false })
  }

  if (!taskId) return null

  return (
    <TaskDetailDialog appearance="task" onClose={closeTask} presentation="modal" size="wide" title="タスク詳細">
      <TaskDetailClient presentation="popup" taskId={taskId} onClose={closeTask} />
    </TaskDetailDialog>
  )
}
