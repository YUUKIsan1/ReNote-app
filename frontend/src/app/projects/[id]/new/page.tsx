import { ProjectNewTaskClient } from "@/components/projects/ProjectNewTaskClient"

export default async function ProjectNewTaskPage({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  const { id } = await params

  // Suspense for useSearchParams lives inside ProjectNewTaskClient to avoid nested PageLoading.
  return <ProjectNewTaskClient projectId={id} />
}
