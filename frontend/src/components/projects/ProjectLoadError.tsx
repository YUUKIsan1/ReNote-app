import Link from "next/link"
import { AlertCircle, ArrowLeft } from "lucide-react"
import { PROJECT_LOAD_ERROR_ESCAPES } from "@/lib/projects/project-error"

export function ProjectLoadError({ message }: { message: string }) {
  return (
    <div className="mx-auto w-full max-w-2xl px-5 py-8 md:px-8">
      <section className="rounded-xl border border-border-default bg-card p-6">
        <AlertCircle aria-hidden className="h-6 w-6 text-status-failed" />
        <h1 className="mt-4 text-lg font-semibold text-text-primary">プロジェクトを開けませんでした</h1>
        <p className="mt-2 text-sm leading-6 text-text-secondary">{message}</p>
        <div className="mt-6 flex flex-wrap gap-2">
          {PROJECT_LOAD_ERROR_ESCAPES.map((escape) => (
            <Link
              className={
                escape.href === "/projects"
                  ? "inline-flex h-10 items-center gap-2 rounded-md bg-brand px-4 text-sm font-semibold text-brand-foreground transition-colors hover:bg-brand-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
                  : "inline-flex h-10 items-center rounded-md border border-border-default px-4 text-sm font-semibold text-text-secondary transition-colors hover:bg-hover hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
              }
              href={escape.href}
              key={escape.href}
            >
              {escape.href === "/projects" ? <ArrowLeft aria-hidden className="h-4 w-4" /> : null}
              {escape.label}
            </Link>
          ))}
        </div>
      </section>
    </div>
  )
}
