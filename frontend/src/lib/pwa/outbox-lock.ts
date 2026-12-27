// One outbox per origin. A lock name must not expose the account or queue contents.
const FLUSH_LOCK = "renote-outbox-flush"

// Without Web Locks, use an empty database separate from the outbox. Only
// the connection that upgraded it owns the lock. Another upgrade must wait
// until that connection closes, including when a tab goes away mid-flush.
function acquireFlushConnection(version?: number): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(FLUSH_LOCK, version)
    let upgraded = false
    request.onupgradeneeded = () => { upgraded = true }
    request.onsuccess = () => {
      const db = request.result
      if (upgraded) return resolve(db)
      db.close()
      resolve(acquireFlushConnection(db.version + 1))
    }
    request.onerror = () => {
      // Another tab may have advanced past our requested version.
      if (request.error?.name === "VersionError") resolve(acquireFlushConnection())
      else reject(request.error)
    }
  })
}

export async function withOutboxLock(drain: () => Promise<void>): Promise<void> {
  if (typeof navigator.locks?.request === "function") {
    await navigator.locks.request(FLUSH_LOCK, drain)
    return
  }
  const connection = await acquireFlushConnection()
  try {
    await drain()
  } finally {
    connection.close()
  }
}
