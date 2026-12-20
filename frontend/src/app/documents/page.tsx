import { DocumentsClient } from "@/components/documents/DocumentsClient"
import { ProjectDocumentsClient } from "@/components/documents/ProjectDocumentsClient"

export default async function DocumentsPage({
  searchParams,
}: {
  searchParams: Promise<{ project_id?: string }>
}) {
  const { project_id: projectId } = await searchParams

  return projectId ? <ProjectDocumentsClient projectId={projectId} /> : <DocumentsClient />
}
