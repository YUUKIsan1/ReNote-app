type Change = { owner: string; ids: string[] }
type Listener = { owner: string; onChange?: (ids: string[]) => void }
const listeners = new Set<Listener>()
const name = "renote-memo-invalidation"

// A remote tab may have no space to persist the guard. Record its notification
// before updating React, even when the only consumer is an in-flight request.
const pending = new Map<string, Map<string, number>>()

export function pendingMemoInvalidations(owner: string) {
  return pending.get(owner)
}

export function confirmMemoInvalidations(owner: string, saved: Map<string, number>) {
  if (pending.get(owner) === saved) pending.delete(owner)
}

function notify({ owner, ids }: Change) {
  const next = new Map(pending.get(owner))
  const now = Date.now()
  for (const id of ids) next.set(id, now)
  pending.set(owner, next)
  for (const listener of listeners) if (listener.owner === owner) listener.onChange?.(ids)
}

function openChannel() {
  try {
    if (typeof window !== "undefined" && window.BroadcastChannel) return new window.BroadcastChannel(name)
  } catch { /* Storage partitioning can disable cross-tab messaging. */ }
}

let channel: BroadcastChannel | undefined

export function subscribeMemoInvalidations(owner: string, onChange?: Listener["onChange"]) {
  const listener = { owner, onChange }
  listeners.add(listener)
  if (!channel) {
    channel = openChannel()
    if (channel) channel.onmessage = ({ data }) => {
      if (Array.isArray(data?.ids) && data.ids.every((id: unknown) => typeof id === "string") &&
          [...listeners].some(entry => entry.owner === data.owner)) notify(data)
    }
  }
  return () => {
    listeners.delete(listener)
    if (!listeners.size) {
      channel?.close()
      channel = undefined
    }
  }
}

// Keep an operation-local record until the caller is ready to publish its
// result. Another transaction can have already persisted and cleared pending.
export function watchMemoInvalidations(owner: string) {
  const ids = new Set<string>()
  const close = subscribeMemoInvalidations(owner, changed => {
    for (const id of changed) ids.add(id)
  })
  return {
    close,
    stale(row: unknown) {
      return !!row && typeof row === "object" && "id" in row && ids.has(String(row.id)) &&
        !("locked" in row && row.locked) && !("protection_enabled" in row && row.protection_enabled)
    },
  }
}

// Never broadcast text, labels, search terms or cursors.
export function invalidateMemos(owner: string, ids: string[]) {
  if (!ids.length) return
  notify({ owner, ids })
  const sender = channel ?? openChannel()
  sender?.postMessage({ owner, ids })
  if (sender !== channel) sender?.close()
}
