"use client"

import { useEffect, useState } from "react"
import { TASKS_CHANGED_EVENT } from "@/lib/api/tasks"

/** Re-run list reads after a Task mutation, including one completed in a popup. */
export function useTaskListRevision() {
  const [revision, setRevision] = useState(0)

  useEffect(() => {
    const changed = () => setRevision((current) => current + 1)
    window.addEventListener(TASKS_CHANGED_EVENT, changed)
    return () => window.removeEventListener(TASKS_CHANGED_EVENT, changed)
  }, [])

  return revision
}
