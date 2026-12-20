"use client"

import { useEffect, useState } from "react"
import { fetchNotionConnection } from "@/lib/api/notion-integration"
import type { NotionConnection } from "@/types/notion-integration"

export function useNotionMemoryGate({ enabled = true }: { enabled?: boolean } = {}) {
  const [connection, setConnection] = useState<NotionConnection | null>(null)
  const [loading, setLoading] = useState(enabled)

  useEffect(() => {
    if (!enabled) return

    let active = true

    fetchNotionConnection()
      .then((fetched) => {
        if (active) setConnection(fetched)
      })
      .catch(() => {
        if (active) setConnection(null)
      })
      .finally(() => {
        if (active) setLoading(false)
      })

    return () => {
      active = false
    }
  }, [enabled])

  const ready = Boolean(
    connection?.connected && connection.sync_enabled && connection.database_id,
  )

  return { connection, loading, ready }
}
