// Durable, account-bound backups. Only this namespace is pruned or cleared.
export const DOCUMENT_DRAFT_PREFIX = "renote:doc-draft:"
export const DOCUMENT_DRAFT_TTL = 30 * 24 * 60 * 60 * 1000
export const DOCUMENT_DRAFT_LIMIT = 30
const MAX_BYTES = 2 * 1024 * 1024
export type DraftStorage = Pick<Storage, "getItem" | "setItem" | "removeItem" | "key" | "length">
export type OwnedDraft<T> = { value: T; savedAt: number }
type StoredDraft<T> = OwnedDraft<T> & { version: 1; ownerId: string }

function draftKeys(storage: DraftStorage) {
  const keys: string[] = []
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i)
    if (key?.startsWith(DOCUMENT_DRAFT_PREFIX)) keys.push(key)
  }
  return keys
}
function parse(raw: string | null): Partial<StoredDraft<unknown>> | null {
  try { const value = JSON.parse(raw ?? "null"); return value && typeof value === "object" ? value : null } catch { return null }
}
export function writeOwnedDraft(storage: DraftStorage, key: string, ownerId: string | null, value: unknown, now = Date.now()) {
  if (!ownerId || !key.startsWith(DOCUMENT_DRAFT_PREFIX)) return
  const encoded = JSON.stringify({ version: 1, ownerId, value, savedAt: now } satisfies StoredDraft<unknown>)
  const bytes = new TextEncoder().encode(encoded).byteLength
  if (bytes > MAX_BYTES) throw new Error("Document draft exceeds storage limit")
  const entries = draftKeys(storage).filter(k => k !== key).flatMap(k => {
    const raw = storage.getItem(k), record = parse(raw)
    if (record?.version !== 1 || typeof record.savedAt !== "number" || !Number.isFinite(record.savedAt) || record.savedAt > now || now - record.savedAt > DOCUMENT_DRAFT_TTL) { storage.removeItem(k); return [] }
    return [{ key: k, savedAt: record.savedAt, bytes: new TextEncoder().encode(raw!).byteLength }]
  }).sort((a, b) => a.savedAt - b.savedAt)
  let total = bytes + entries.reduce((n, e) => n + e.bytes, 0)
  while (entries.length >= DOCUMENT_DRAFT_LIMIT || total > MAX_BYTES) {
    const oldest = entries.shift()!
    storage.removeItem(oldest.key)
    total -= oldest.bytes
  }
  storage.setItem(key, encoded)
}
export function readOwnedDraftRecord<T>(storage: DraftStorage, key: string, ownerId: string | null, now = Date.now()): OwnedDraft<T> | null {
  if (!ownerId || !key.startsWith(DOCUMENT_DRAFT_PREFIX)) return null
  const record = parse(storage.getItem(key))
  if (!record) return null
  if (record.ownerId !== ownerId || record.version !== 1 || record.value == null || typeof record.savedAt !== "number" || !Number.isFinite(record.savedAt) || record.savedAt > now || now - record.savedAt > DOCUMENT_DRAFT_TTL) {
    storage.removeItem(key)
    return null
  }
  return { value: record.value as T, savedAt: record.savedAt }
}
export function readOwnedDraft<T>(storage: DraftStorage, key: string, ownerId: string | null): T | null {
  return readOwnedDraftRecord<T>(storage, key, ownerId)?.value ?? null
}
// Migrate only a verified owner's old same-tab backup. Never adopt unowned data.
export function migrateOwnedDraft(legacy: DraftStorage, durable: DraftStorage, key: string, ownerId: string | null) {
  if (!ownerId) return
  const record = parse(legacy.getItem(key))
  if (!record) return
  if (record.ownerId === ownerId && record.value != null && !durable.getItem(key)) writeOwnedDraft(durable, key, ownerId, record.value)
  legacy.removeItem(key)
}
export function clearAllDocumentDrafts(storage: DraftStorage) { draftKeys(storage).forEach(key => storage.removeItem(key)) }
