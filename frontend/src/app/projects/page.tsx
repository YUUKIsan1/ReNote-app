import { Suspense } from "react"
import { ProjectHomeClient } from "@/components/projects/ProjectHomeClient"

export default function ProjectsPage() {
  return (
    <Suspense fallback={<ProjectsPageFallback />}>
      <ProjectHomeClient />
    </Suspense>
  )
}

function ProjectsPageFallback() {
  return (
    <div className="mx-auto w-full max-w-[720px] px-4 py-6 sm:px-6 sm:py-8">
      <div className="h-16 rounded-lg border border-border-default bg-card" />
      <div className="mt-6 space-y-3">
        {[0, 1, 2].map((item) => (
          <div className="h-16 rounded-xl border border-border-default bg-card" key={item} />
        ))}
      </div>
    </div>
  )
}
