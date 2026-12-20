import { PostDraftsClient } from "@/components/posts/PostDraftsClient"

export default async function PostsManagePage({
  searchParams,
}: {
  searchParams: Promise<{ returnTo?: string | string[] }>
}) {
  const params = await searchParams
  const requestedReturnTo = Array.isArray(params.returnTo) ? params.returnTo[0] : params.returnTo
  const returnHref = requestedReturnTo === "/posts/new" ? requestedReturnTo : undefined

  return <PostDraftsClient returnHref={returnHref} />
}
