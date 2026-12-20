"use client"

import { Check, Pencil } from "lucide-react"
import { MarkdownRenderer } from "@/components/markdown/MarkdownRenderer"
import { RevisionForm } from "@/components/tasks/RevisionForm"
import type { TaskSection } from "@/types/task"

export function SectionApproval({
  markdown,
  disabled,
  section,
  onChange,
}: {
  markdown: string
  disabled: boolean
  section: TaskSection
  onChange: (section: TaskSection) => void
}) {
  const isRevising = section.status === "revising"

  return (
    <section className="rounded-lg border border-border-default bg-card p-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <h2 className="text-lg font-semibold text-text-primary">{section.heading}</h2>
        <div className="inline-flex h-9 w-fit rounded-md border border-border-default bg-primary p-1">
          <button
            className={`inline-flex items-center gap-1.5 rounded px-3 text-xs font-semibold transition-colors ${
              !isRevising ? "bg-status-approved/15 text-status-approved" : "text-text-muted hover:text-text-primary"
            }`}
            disabled={disabled}
            type="button"
            onClick={() => onChange({ ...section, status: "ok", revision_note: null })}
          >
            <Check className="h-3.5 w-3.5" />
            OK
          </button>
          <button
            className={`inline-flex items-center gap-1.5 rounded px-3 text-xs font-semibold transition-colors ${
              isRevising ? "bg-status-revising/15 text-status-revising" : "text-text-muted hover:text-text-primary"
            }`}
            disabled={disabled}
            type="button"
            onClick={() => onChange({ ...section, status: "revising", revision_note: section.revision_note ?? "" })}
          >
            <Pencil className="h-3.5 w-3.5" />
            修正
          </button>
        </div>
      </div>

      <div className="mt-4 rounded-md border border-border-default/70 bg-primary px-4 py-3">
        <MarkdownRenderer markdown={markdown} />
      </div>

      {isRevising && (
        <RevisionForm
          value={section.revision_note ?? ""}
          onChange={(value) => onChange({ ...section, revision_note: value })}
        />
      )}
    </section>
  )
}
