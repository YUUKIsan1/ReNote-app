import Link from "next/link"
import { Plus } from "lucide-react"

export function ProjectOverviewEmpty() {
  return (
    <section className="rounded-xl border border-border-default bg-card p-5">
      <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.16em] text-text-muted">プロジェクト</p>
      <h1 className="mt-3 text-base font-semibold text-text-primary">概要</h1>
      <p className="mt-2 text-sm text-text-secondary">作成されてません</p>
      <Link
        className="action-primary mt-5"
        href="/projects?view=create"
      >
        <Plus className="h-4 w-4" />
        作成
      </Link>
    </section>
  )
}
