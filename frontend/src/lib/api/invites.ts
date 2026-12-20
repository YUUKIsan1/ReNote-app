import { resolveConfiguredApiBaseUrl } from "@/lib/api/api-routing"

export interface InvitePreview {
  public_id: string
  username: string
  display_name: string
  initials: string
}

export function buildInvitePath(publicId: string) {
  return `/invite/${encodeURIComponent(publicId)}`
}

export function buildInviteUrl(publicId: string, origin?: string) {
  const path = buildInvitePath(publicId)
  if (origin) return `${origin}${path}`
  if (typeof window !== "undefined") return `${window.location.origin}${path}`
  return path
}

export async function fetchInvitePreview(publicId: string): Promise<InvitePreview> {
  const path = `/api/v1/people/invites/${encodeURIComponent(publicId)}`
  const response = await fetch(resolveConfiguredApiBaseUrl(path) + path, { cache: "no-store" })

  if (!response.ok) {
    throw new Error(response.status === 404 ? "招待リンクが無効です" : "招待情報を取得できませんでした")
  }

  const body = (await response.json()) as { invite: InvitePreview }
  return body.invite
}
