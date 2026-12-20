import { DocumentDetailClient } from "@/components/documents/DocumentDetailClient"

export default async function DocumentDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>
  searchParams: Promise<{ project_id?: string }>
}) {
  const { id } = await params
  const { project_id: projectId } = await searchParams
  return <DocumentDetailClient documentId={id} projectId={projectId} />
}
