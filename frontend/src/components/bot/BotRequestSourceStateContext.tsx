"use client"

import { createContext } from "react"

// Optional readiness for editable sources. Ordinary Task/Document views retain
// their existing behavior; all sheet follow-up forms share the same gate.
export const BotRequestSourceStateContext = createContext<{
  blockedReason: string | null
  revision?: number | string
  description?: string
}>({ blockedReason: null })
