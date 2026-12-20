import { FileSearch, FileText, FileCode, FileCheck } from "lucide-react"
import Link from "next/link"
import type { DashboardDocument } from "@/types/dashboard"

interface Props {
  documents: DashboardDocument[]
}

const ICON_MAP = {
  research: FileSearch,
  draft: FileText,
  code: FileCode,
  review: FileCheck,
} as const

function formatTimestamp(iso: string): string {
  const [, month, day, hour, minute] =
    iso.match(/^\d{4}-(\d{2})-(\d{2})T(\d{2}):(\d{2})/) ?? []

  if (!month || !day || !hour || !minute) return iso
  return `${Number(month)}/${Number(day)} ${hour}:${minute}`
}

export function RecentDocuments({ documents }: Props) {
  if (documents.length === 0) {
    return (
      <div className="app-surface rounded-2xl p-10 text-center">
        <p className="text-sm text-text-muted">まだドキュメントはありません</p>
      </div>
    )
  }

  return (
    <div className="app-surface relative overflow-hidden rounded-2xl p-2 transition-colors duration-200 hover:border-[#3a463e] sm:p-3">
      <div className="pointer-events-none absolute inset-x-0 top-0 h-12 bg-gradient-to-b from-white/[0.02] to-transparent" />
      <div className="relative">
        {documents.map((doc) => {
          const Icon = ICON_MAP[doc.type]
          return (
            <Link
              className="group flex items-start gap-3 rounded-xl border-b border-border-default/40 px-3 py-4 transition-colors last:border-b-0 hover:bg-hover/60 sm:gap-4"
              href={`/documents/${doc.id}`}
              key={doc.id}
            >
              <Icon className="mt-0.5 h-4 w-4 shrink-0 text-text-muted transition-colors group-hover:text-brand" />
              <div className="min-w-0 flex-1">
                <div className="flex items-baseline justify-between gap-3">
                  <h3 className="truncate text-sm font-medium text-text-primary">{doc.title}</h3>
                  <time className="shrink-0 text-[11px] text-text-muted tabular-nums">
                    {formatTimestamp(doc.generated_at)}
                  </time>
                </div>
                <p className="mt-1 truncate text-xs text-text-secondary">{doc.excerpt}</p>
              </div>
            </Link>
          )
        })}
      </div>
    </div>
  )
}
