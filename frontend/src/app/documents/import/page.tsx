import { ObsidianImportClient } from "@/components/documents/ObsidianImportClient"

export default async function ObsidianImportPage({
  searchParams,
}: {
  searchParams: Promise<{ project_id?: string }>
}) {
  const { project_id: projectId } = await searchParams

  return <ObsidianImportClient initialProjectId={projectId} />
}
