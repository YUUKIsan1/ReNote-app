import { EditPostClient } from "@/components/posts/EditPostClient"

export default async function EditPostPage({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  const { id } = await params
  return <EditPostClient postId={id} />
}
