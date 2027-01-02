import type { TestContext } from "node:test"

export function setPostsEnabled(t: TestContext, enabled: boolean) {
  const previous = process.env.NEXT_PUBLIC_POSTS_ENABLED
  t.after(() => {
    if (previous === undefined) delete process.env.NEXT_PUBLIC_POSTS_ENABLED
    else process.env.NEXT_PUBLIC_POSTS_ENABLED = previous
  })
  if (enabled) process.env.NEXT_PUBLIC_POSTS_ENABLED = "true"
  else delete process.env.NEXT_PUBLIC_POSTS_ENABLED
}
