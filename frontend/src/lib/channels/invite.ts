export const CHANNEL_INVITE_PATH = "/channel-invites"

const CHANNEL_INVITE_TOKEN_PATTERN = /^[A-Za-z0-9_-]{20,48}$/

export function channelInvitePath(token: string): string {
  return `${CHANNEL_INVITE_PATH}/${encodeURIComponent(token)}`
}

export function parseChannelInviteToken(input: string): string | null {
  const trimmed = input.trim()
  if (!trimmed) return null

  const fromPath = tokenFromPathname(trimmed)
  if (fromPath) return fromPath

  try {
    const fromUrl = tokenFromPathname(new URL(trimmed).pathname)
    if (fromUrl) return fromUrl
  } catch {
    // Not a URL. Fall through to a bare token.
  }

  return CHANNEL_INVITE_TOKEN_PATTERN.test(trimmed) ? trimmed : null
}

function tokenFromPathname(pathname: string): string | null {
  const match = pathname.match(/\/channel-invites\/([^/]+)/)
  if (!match) return null
  try {
    const token = decodeURIComponent(match[1])
    return CHANNEL_INVITE_TOKEN_PATTERN.test(token) ? token : null
  } catch {
    return null
  }
}
