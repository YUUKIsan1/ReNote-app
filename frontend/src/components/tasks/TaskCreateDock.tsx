"use client"

import { useEffect, useState } from "react"
import { usePathname, useRouter } from "next/navigation"
import { ListTodo, X } from "lucide-react"
import {
  TASK_CREATE_DRAFT_CHANGED_EVENT,
  clearTaskCreateDraft,
  readTaskCreateDraft,
  shouldShowTaskCreateDock,
  taskCreateDraftHref,
  type TaskCreateDraft,
} from "@/lib/tasks/create-draft"

export function TaskCreateDock() {
  const pathname = usePathname()
  const router = useRouter()
  const [draft, setDraft] = useState<TaskCreateDraft | null>(null)

  useEffect(() => {
    function sync() {
      setDraft(readTaskCreateDraft(window.sessionStorage))
    }

    sync()
    window.addEventListener(TASK_CREATE_DRAFT_CHANGED_EVENT, sync)
    window.addEventListener("storage", sync)
    return () => {
      window.removeEventListener(TASK_CREATE_DRAFT_CHANGED_EVENT, sync)
      window.removeEventListener("storage", sync)
    }
  }, [])

  if (!shouldShowTaskCreateDock(pathname, draft) || !draft) return null

  const title = draft.title.trim() || "作業の下書き"

  return (
    <div className={`pointer-events-none fixed inset-x-0 bottom-0 z-40 flex justify-end px-4 pb-[calc(9.5rem+env(safe-area-inset-bottom))] md:inset-x-auto md:bottom-24 md:right-6 md:px-0 md:pb-0`}>
      <div
        className="task-create-dock pointer-events-auto flex max-w-[min(100%,20rem)] items-center gap-2 rounded-xl border border-border-default bg-card p-2 pl-3 shadow-lg"
        role="status"
      >
        <button
          className="flex min-w-0 flex-1 items-center gap-2 rounded-lg px-1 py-1 text-left transition-colors hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
          onClick={() => router.push(taskCreateDraftHref(draft))}
          type="button"
        >
          <ListTodo aria-hidden className="h-4 w-4 shrink-0 text-brand" />
          <span className="min-w-0">
            <span className="block truncate text-xs font-semibold text-text-muted">続けて追加</span>
            <span className="mt-0.5 block truncate text-sm font-medium text-text-primary">{title}</span>
          </span>
        </button>
        <button
          aria-label="下書きを破棄"
          className="grid h-11 w-11 shrink-0 place-items-center rounded-lg text-text-muted md:h-9 md:w-9 transition-colors hover:bg-hover hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
          onClick={() => clearTaskCreateDraft(window.sessionStorage)}
          type="button"
        >
          <X aria-hidden className="h-4 w-4" />
        </button>
      </div>
    </div>
  )
}
