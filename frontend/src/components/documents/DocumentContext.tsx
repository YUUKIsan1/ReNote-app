import Link from "next/link"
import { notifyDocumentsChanged } from "@/lib/documents/events"
import { projectDocumentsPath } from "@/lib/projects/project-view"
import type { DocumentDetail } from "@/types/document"

export function matchesDocumentContext(document: DocumentDetail, documentId: string, projectId?: string) {
  return document.id === documentId && (projectId === undefined || document.project?.id === projectId)
}

export function DocumentUnavailable({ projectId, onClose }: { projectId?: string; onClose?: () => void }) {
  return <div className="space-y-4 p-4">
    <p role="alert" className="text-sm text-text-secondary">このドキュメントを開けません。一覧を更新して選び直してください。</p>
    {onClose
      ? <button type="button" className="action-secondary" onClick={() => { notifyDocumentsChanged(); onClose() }}>一覧に戻って更新</button>
      : <Link className="action-secondary" href={projectId ? projectDocumentsPath(projectId) : "/documents"}>一覧に戻る</Link>}
  </div>
}
