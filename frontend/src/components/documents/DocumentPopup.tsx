"use client"

import type { MouseEvent as ReactMouseEvent, ReactNode } from "react"
import { useState } from "react"
import { useRouter } from "next/navigation"
import { DocumentDetailClient } from "@/components/documents/DocumentDetailClient"
import { matchesDocumentContext } from "./DocumentContext"
import { EditDocumentClient } from "@/components/documents/EditDocumentClient"
import { TaskDetailDialog, useTaskDetailConfirmLeave } from "@/components/tasks/TaskDetailDialog"
import { DOCUMENT_POPUP_PARAM, documentIdFromUrl, openPopupHref, TASK_POPUP_PARAM, taskIdFromUrl } from "@/lib/navigation/entity-popup"

/** Read, edit and organize one Document without leaving the page underneath. */
export function DocumentPopup({ documentId, projectId, onClose }: { documentId: string; projectId?: string; onClose: () => void }) {
  const [editing, setEditing] = useState(false)
  return (
    <TaskDetailDialog appearance="document" onClose={onClose} presentation="modal" size="wide" title="ドキュメント詳細">
      <PopupLinks documentId={documentId} onEdit={() => setEditing(true)}>
        <DocumentDetailClient documentId={documentId} projectId={projectId} popup={{
          editing,
          onClose,
          renderEditor: (owner, onSaved) => <EditDocumentClient documentId={documentId} projectContextId={projectId} owner={owner} popup={{
            onClose,
            onCancel: () => setEditing(false),
            onSaved: (saved) => {
              if (!matchesDocumentContext(saved, documentId, projectId)) return onClose()
              onSaved(saved)
              setEditing(false)
            },
          }} />,
        }} />
      </PopupLinks>
    </TaskDetailDialog>
  )
}

function PopupLinks({ children, documentId, onEdit }: { children: ReactNode; documentId: string; onEdit: () => void }) {
  const router = useRouter()
  const confirmLeave = useTaskDetailConfirmLeave()

  function handleClick(event: ReactMouseEvent<HTMLDivElement>) {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    const anchor = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>("a[href]") : null
    if (!anchor || (anchor.target && anchor.target !== "_self") || anchor.hasAttribute("download")) return
    if (anchor.getAttribute("href")?.startsWith("#")) return
    const url = new URL(anchor.href, window.location.href)
    const origin = window.location.origin
    if (url.origin !== origin) return

    event.preventDefault()
    event.stopPropagation()
    if (url.pathname === `/documents/${documentId}/edit`) {
      onEdit()
      return
    }
    const taskId = taskIdFromUrl(url, origin)
    const nextDocumentId = documentIdFromUrl(url, origin)
    const href = taskId ? openPopupHref(window.location.href, TASK_POPUP_PARAM, taskId)
      : nextDocumentId ? openPopupHref(window.location.href, DOCUMENT_POPUP_PARAM, nextDocumentId, url.searchParams.get("project_id"))
      : `${url.pathname}${url.search}${url.hash}`
    void (async () => {
      if (confirmLeave && !await confirmLeave()) return
      router.push(href, { scroll: !taskId && !nextDocumentId })
    })()
  }

  return <div className="min-w-0 px-4 py-4 [overflow-wrap:anywhere] sm:px-7 sm:py-6" data-popup-links="self" onClickCapture={handleClick}>{children}</div>
}
