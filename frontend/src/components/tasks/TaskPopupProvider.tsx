"use client"

import { Suspense, useEffect, type ReactNode } from "react"
import dynamic from "next/dynamic"
import { usePathname, useRouter, useSearchParams } from "next/navigation"
import { DOCUMENT_POPUP_PARAM, documentIdFromUrl, openPopupHref, TASK_POPUP_PARAM, taskIdFromUrl } from "@/lib/navigation/entity-popup"
import { hasPopStateGuard } from "@/lib/navigation/history-guard"

const TaskDetailClient = dynamic(
  () => import("@/components/tasks/TaskDetailClient").then((mod) => mod.TaskDetailClient),
  { ssr: false },
)
const TaskDetailDialog = dynamic(
  () => import("@/components/tasks/TaskDetailDialog").then((mod) => mod.TaskDetailDialog),
  { ssr: false },
)

const DocumentPopup = dynamic(
  () => import("@/components/documents/DocumentPopup").then((mod) => mod.DocumentPopup),
  { ssr: false },
)

export function TaskPopupProvider({ children }: { children: ReactNode }) {
  const router = useRouter()

  useEffect(() => {
    function handleDocumentClick(event: MouseEvent) {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
      const target = event.target
      if (!(target instanceof Element)) return

      const link = target.closest<HTMLAnchorElement>('a[href]')
      if (!link || link.target || link.hasAttribute("download") || link.dataset.taskPopup === "false") return
      // These surfaces check for unsaved input before they follow their own links.
      if (link.closest('[data-popup-links="self"]')) return

      const url = new URL(link.href, window.location.href)
      const nextTaskId = taskIdFromUrl(url, window.location.origin)
      if (nextTaskId) {
        event.preventDefault()
        router.push(openPopupHref(window.location.href, TASK_POPUP_PARAM, nextTaskId), { scroll: false })
        return
      }

      const nextDocumentId = documentIdFromUrl(url, window.location.origin)
      if (!nextDocumentId || url.pathname === window.location.pathname) return
      // With unsaved input on the page, leave the click to that editor's own confirmation.
      if (hasPopStateGuard()) return
      event.preventDefault()
      router.push(openPopupHref(window.location.href, DOCUMENT_POPUP_PARAM, nextDocumentId), { scroll: false })
    }

    // Capture before Next.js Link prevents the browser navigation in its own click handler.
    document.addEventListener("click", handleDocumentClick, true)
    return () => document.removeEventListener("click", handleDocumentClick, true)
  }, [router])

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
  const taskId = searchParams.get(TASK_POPUP_PARAM)
  const documentId = searchParams.get(DOCUMENT_POPUP_PARAM)

  function closePopup() {
    const params = new URLSearchParams(searchParams.toString())
    params.delete(TASK_POPUP_PARAM)
    params.delete(DOCUMENT_POPUP_PARAM)
    const query = params.toString()
    router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false })
  }

  if (!taskId) return documentId ? <DocumentPopup key={documentId} documentId={documentId} onClose={closePopup} /> : null

  return (
    <TaskDetailDialog appearance="task" onClose={closePopup} presentation="modal" size="wide" title="タスク詳細">
      <TaskDetailClient presentation="popup" taskId={taskId} onClose={closePopup} />
    </TaskDetailDialog>
  )
}
