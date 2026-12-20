import { NewPostClient } from "@/components/posts/NewPostClient"

export default async function NewPostPage({
  searchParams,
}: {
  searchParams: Promise<{ project_id?: string; post_format?: string }>
}) {
  const { project_id: projectId, post_format: postFormat } = await searchParams
  const initialPostFormat = postFormat === "slide" ? "slide" : "article"

  return <NewPostClient initialPostFormat={initialPostFormat} initialProjectId={projectId} />
}
