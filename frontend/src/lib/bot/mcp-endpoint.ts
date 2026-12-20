export function botMcpEndpoint(workersUrl: string | undefined): string | null {
  if (!workersUrl || /[\s\\?#]/.test(workersUrl)) return null
  try {
    const url = new URL(workersUrl)
    if (
      url.protocol !== "https:" || url.username || url.password ||
      url.pathname !== "/" || url.port
    ) return null
    return `${url.origin}/mcp`
  } catch {
    return null
  }
}
