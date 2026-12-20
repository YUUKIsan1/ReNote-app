"use client"

import { useContext, useEffect } from "react"
import { BotRequestDockContext } from "@/components/bot/BotRequestDockContext"

// Register only the displayed saved source. Requests stay inside the mascot.
export function SheetBotRequests({ owner, documentId, revision, metadataVersion, blockedReason }: {
  owner: string; documentId: string; revision: number; metadataVersion?: string; blockedReason: string | null
}) {
  const registerSource = useContext(BotRequestDockContext)?.registerSource
  useEffect(() => registerSource?.({ owner, kind: "document", id: documentId, revision: `${revision}:${metadataVersion ?? ""}`, blockedReason,
    description: "保存済みのシートの列名と全行を表形式でBotへ渡します。リンク先の本文や未保存の内容は含めません。",
  }), [registerSource, owner, documentId, revision, metadataVersion, blockedReason])
  return null
}
