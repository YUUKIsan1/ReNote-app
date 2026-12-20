"use client"

import { createContext } from "react"

export type BotRequestSourceReadiness = { owner: string; kind: "task" | "document"; id: string; revision: number | string; blockedReason: string | null; description?: string }

export const BotRequestDockContext = createContext<{ registerSource: (source: BotRequestSourceReadiness) => () => void; open: () => void; expanded: boolean; dialogId: string } | null>(null)
