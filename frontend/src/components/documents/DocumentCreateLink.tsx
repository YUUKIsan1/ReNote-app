import Link from "next/link"
import { FilePlus2 } from "lucide-react"
import { DOCUMENT_CREATE_LABEL, documentCreateHref } from "@/lib/documents/document-create"

export function DocumentCreateLink({
  className,
  projectId,
  size = "md",
}: {
  className?: string
  projectId?: string | null
  size?: "sm" | "md"
}) {
  const sizeClass = size === "sm" ? "h-9 px-3 text-sm" : "h-10 px-4 text-sm"

  return (
    <Link
      className={
        className ??
        `inline-flex shrink-0 items-center justify-center gap-2 rounded-md bg-brand font-semibold text-brand-foreground transition-colors hover:bg-brand-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40 ${sizeClass}`
      }
      href={documentCreateHref(projectId)}
    >
      <FilePlus2 aria-hidden className="h-4 w-4" />
      {DOCUMENT_CREATE_LABEL}
    </Link>
  )
}
