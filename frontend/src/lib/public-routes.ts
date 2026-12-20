const PUBLIC_POLICY_PATHS = ["/privacy", "/terms", "/contact"]

export function isPublicPolicyPath(pathname: string) {
  return PUBLIC_POLICY_PATHS.includes(pathname)
}

export function isPublicAdSurfacePath(pathname: string) {
  return pathname === "/posts" || pathname.startsWith("/p/")
}
