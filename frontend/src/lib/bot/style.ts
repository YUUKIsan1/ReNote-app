import { apiFetchForOwner } from "@/lib/api/client"
export type StyleReference = { id: string; title: string }
export type BotStyleSettings = { style_document: StyleReference | null; metrics_sheet: StyleReference | null }
export type StyleSelection = { style_document_id?: string | null; metrics_sheet_id?: string | null }
const path = "/api/v1/bot/style-settings"
export function readBotStyleSettings(owner: string, signal?: AbortSignal) {
  return apiFetchForOwner<BotStyleSettings>(path, owner, { cache: "no-store", credentials: "omit", signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15000)]) : AbortSignal.timeout(15000) })
}
export function saveBotStyleSettings(owner: string, selection: StyleSelection) {
  return apiFetchForOwner<BotStyleSettings>(path, owner, { method: "PUT", body: JSON.stringify(selection), cache: "no-store", credentials: "omit", signal: AbortSignal.timeout(15000) })
}
