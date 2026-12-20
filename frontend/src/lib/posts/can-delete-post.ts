export function canDeletePublicPost(
  viewerUsername: string | null | undefined,
  authorUsername: string | null | undefined,
): boolean {
  const viewer = viewerUsername?.trim()
  const author = authorUsername?.trim()
  return Boolean(viewer && author && viewer === author)
}
