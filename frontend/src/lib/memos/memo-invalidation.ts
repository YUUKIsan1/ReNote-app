type Change = { owner: string; ids: string[] }
type Listener = (change: Change) => void
const listeners = new Set<Listener>()
const name = "renote-memo-invalidation"

function notify(change: Change) {
  for (const listener of listeners) listener(change)
}

function openChannel() {
  try {
    if (typeof window !== "undefined" && window.BroadcastChannel) return new window.BroadcastChannel(name)
  } catch { /* Storage partitioning can disable cross-tab messaging. */ }
}

let channel: BroadcastChannel | undefined

export function subscribeMemoInvalidations(listener: Listener) {
  listeners.add(listener)
  if (!channel) {
    channel = openChannel()
    if (channel) channel.onmessage = ({ data }) => {
      if (typeof data?.owner === "string" && Array.isArray(data.ids)) notify(data)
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

// Never broadcast text, labels, search terms or cursors.
export function invalidateMemos(owner: string, ids: string[]) {
  if (!ids.length) return
  notify({ owner, ids })
  const sender = channel ?? openChannel()
  sender?.postMessage({ owner, ids })
  if (sender !== channel) sender?.close()
}
