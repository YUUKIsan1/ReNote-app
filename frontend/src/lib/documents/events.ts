import { useEffect, useState } from "react"

const DOCUMENTS_CHANGED_EVENT = "renote:documents-changed"

export function notifyDocumentsChanged() {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(DOCUMENTS_CHANGED_EVENT))
}

/** Re-run list reads after a Document mutation, including one completed in a popup. */
export function useDocumentListRevision() {
  const [revision, setRevision] = useState(0)

  useEffect(() => {
    const changed = () => setRevision((current) => current + 1)
    window.addEventListener(DOCUMENTS_CHANGED_EVENT, changed)
    return () => window.removeEventListener(DOCUMENTS_CHANGED_EVENT, changed)
  }, [])

  return revision
}
