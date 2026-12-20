import type { BotRequestPreview } from "./requests"

const key = (owner: string) => `renote:bot-request-choice:${encodeURIComponent(owner)}`
export const draftConnections = (preview: BotRequestPreview) => preview.connections.filter(connection => connection.can_draft)
export function rememberBotChoice(owner: string, connectionId: string, routeId: string | null = null): void {
  try { window.sessionStorage.setItem(key(owner), JSON.stringify({ connectionId, routeId })) } catch { /* Preference storage is optional. */ }
}
export function preferredBotChoice(owner: string, preview: BotRequestPreview): string {
  const choices = draftConnections(preview)
  let remembered: string | null = null
  let rememberedRoute: string | null = null
  try {
    const raw = window.sessionStorage.getItem(key(owner))
    const value: unknown = raw?.startsWith("{") ? JSON.parse(raw) : raw
    if (typeof value === "string") remembered = value // Existing tab preference compatibility.
    else if (value && typeof value === "object" && "connectionId" in value && typeof value.connectionId === "string") {
      remembered = value.connectionId
      if ("routeId" in value && typeof value.routeId === "string") rememberedRoute = value.routeId
    }
  } catch { /* Use the verified server route. */ }
  const routed = preview.assignees?.find(route => route.slot === "muse" && !route.connection_stale)?.connection_id
  // A reconsent replacement supersedes its predecessor, while an explicitly different Bot stays selected.
  if (routed && rememberedRoute && remembered === rememberedRoute && routed !== rememberedRoute && choices.some(choice => choice.id === routed)) return routed
  return choices.find(choice => choice.id === remembered)?.id ?? choices.find(choice => choice.id === routed)?.id ?? choices[0]?.id ?? ""
}
