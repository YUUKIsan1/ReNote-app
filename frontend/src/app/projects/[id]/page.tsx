import { Suspense } from "react"
import { ProjectWorkClient } from "@/components/projects/ProjectWorkClient"

export default async function ProjectDetailPage({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  const { id } = await params

  // useSearchParams Suspense: keep previous shell visible instead of a second full-page loader.
  return (
    <Suspense fallback={null}>
      <ProjectWorkClient projectId={id} />
    </Suspense>
  )
}
