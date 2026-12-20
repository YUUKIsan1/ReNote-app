export type ProjectHomeScreen = "loading" | "error" | "create" | "list"

export function projectHomeScreen(input: {
  error: string | null
  loading: boolean
  showCreate: boolean
}): ProjectHomeScreen {
  if (input.showCreate) return "create"
  if (input.loading) return "loading"
  if (input.error) return "error"
  return "list"
}
