import { NewSheetClient } from "@/components/sheets/NewSheetClient"
import { NewDocumentClient } from "@/components/documents/NewDocumentClient"

export default async function NewDocumentPage({
  searchParams,
}: {
  searchParams: Promise<{ project_id?: string; return_to?: string; format?: string; import?: string }>
}) {
  const { project_id: projectId, return_to: returnTo, format, import: openImport } = await searchParams

  if (format === "sheet") return <NewSheetClient initialImportOpen={openImport === "1"} initialProjectId={projectId} returnToProject={returnTo === "project" && Boolean(projectId)} />
  return <NewDocumentClient initialProjectId={projectId} returnToProject={returnTo === "project"} />
}
