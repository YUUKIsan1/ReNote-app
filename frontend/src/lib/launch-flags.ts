/** マスコット表示の一時停止。復活させるときは NEXT_PUBLIC_MASCOT_ENABLED=true にして再ビルドする。 */
export function isMascotEnabled(value = process.env.NEXT_PUBLIC_MASCOT_ENABLED): boolean {
  return value === "true"
}

/** 投稿の欄・入口の一時停止。復活させるときは NEXT_PUBLIC_POSTS_ENABLED=true にして再ビルドする。 */
export function isPostsEnabled(value = process.env.NEXT_PUBLIC_POSTS_ENABLED): boolean {
  return value === "true"
}

export function isAdSlotsEnabled(value = process.env.NEXT_PUBLIC_AD_SLOTS_ENABLED): boolean {
  return value === "true"
}

export function isAdSenseEnabled(value = process.env.NEXT_PUBLIC_ADSENSE_ENABLED): boolean {
  return value === "true"
}

export function isNotionTokenConnectEnabled(
  nodeEnv = process.env.NODE_ENV,
  override = process.env.NEXT_PUBLIC_NOTION_TOKEN_CONNECT_ENABLED,
): boolean {
  return nodeEnv !== "production" || override === "true"
}

export function isBotRequestsUiEnabled(
  value = process.env.NEXT_PUBLIC_BOT_REQUESTS_UI_ENABLED,
): boolean {
  return value === "true"
}

export function isBotRequestAssigneesEnabled(
  value = process.env.NEXT_PUBLIC_BOT_REQUEST_ASSIGNEES_ENABLED,
): boolean {
  return value === "true"
}

/** 朝までに. Exactly "true" only; the Worker flag and SQL must also be ready (preview.overnight.enabled). */
export function isBotRequestOvernightEnabled(
  value = process.env.NEXT_PUBLIC_BOT_REQUEST_OVERNIGHT_ENABLED,
): boolean {
  return value === "true"
}

/** Home 朝の受け取り. Exactly "true" only; when off Home makes no extra API call. */
export function isBotInboxEnabled(
  value = process.env.NEXT_PUBLIC_BOT_INBOX_ENABLED,
): boolean {
  return value === "true"
}

export function isBotConnectionsEnabled(
  value = process.env.NEXT_PUBLIC_BOT_CONNECTIONS_ENABLED,
): boolean {
  return value === "true"
}

/** default off in every environment; owner enables after SQL verification. */
export function isBotStyleNoteEnabled(value = process.env.NEXT_PUBLIC_BOT_STYLE_NOTE_ENABLED): boolean {
  return value === "true"
}
