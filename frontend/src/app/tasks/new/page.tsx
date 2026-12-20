import { redirect } from "next/navigation"

export default async function NewTaskPage({
  searchParams,
}: {
  searchParams: Promise<{ project_id?: string }>
}) {
  const params = await searchParams

  if (params.project_id) {
    redirect(`/projects/${params.project_id}/new`)
  }

  redirect("/projects")
}
