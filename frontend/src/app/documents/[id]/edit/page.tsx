import { EditDocumentClient } from "@/components/documents/EditDocumentClient"

export default async function EditDocumentPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>
  searchParams: Promise<{ project_id?: string }>
}) {
  const { id } = await params
  const { project_id: projectId } = await searchParams
  return <EditDocumentClient documentId={id} projectContextId={projectId} />
}
