import Link from "next/link"
import { FilePlus2 } from "lucide-react"
import { DOCUMENT_CREATE_LABEL, documentCreateHref } from "@/lib/documents/document-create"

export function DocumentCreateLink({
  className,
  projectId,
}: {
  className?: string
  projectId?: string | null
}) {
  return (
    <Link
      className={className ?? "action-primary shrink-0"}
      href={documentCreateHref(projectId)}
    >
      <FilePlus2 aria-hidden className="h-4 w-4" />
      {DOCUMENT_CREATE_LABEL}
    </Link>
  )
}
