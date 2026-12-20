import { FileCheck, FileCode, FileSearch, FileText } from "lucide-react"
import type { DocumentType } from "@/types/document"

export const DOCUMENT_TYPE_OPTIONS: { label: string; value: DocumentType | "" }[] = [
  { label: "すべて", value: "" },
  { label: "リサーチ", value: "research" },
  { label: "下書き", value: "draft" },
  { label: "コード", value: "code" },
  { label: "レビュー", value: "review" },
]

export const DOCUMENT_TYPE_META = {
  research: {
    label: "リサーチ",
    icon: FileSearch,
    className: "border-sky-400/20 bg-sky-400/10 text-sky-200",
    accent: "bg-sky-400/70",
  },
  draft: {
    label: "下書き",
    icon: FileText,
    className: "border-brand/25 bg-brand-muted text-brand",
    accent: "bg-brand",
  },
  code: {
    label: "コード",
    icon: FileCode,
    className: "border-emerald-400/20 bg-emerald-400/10 text-emerald-200",
    accent: "bg-emerald-400/70",
  },
  review: {
    label: "レビュー",
    icon: FileCheck,
    className: "border-amber-400/20 bg-amber-400/10 text-amber-200",
    accent: "bg-amber-400/70",
  },
} as const

export function formatDocumentTime(iso: string) {
  return new Intl.DateTimeFormat("ja-JP", {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(iso))
}
