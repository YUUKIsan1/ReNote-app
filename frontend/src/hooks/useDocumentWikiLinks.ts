"use client"

import { useEffect, useMemo, useState } from "react"
import { readFreshBrowserSessionUserId } from "@/lib/api/client"
import { fetchDocumentLinkIndex } from "@/lib/api/documents"
import { createLinkIndexStore, type LinkIndexState } from "@/lib/documents/link-index-store"
import { DOCUMENT_OBSIDIAN_SYNTAX, type ObsidianSyntaxOptions } from "@/lib/markdown/obsidian-syntax"
import { createWikiLinkOptions, type DocumentLinkEntry } from "@/lib/markdown/wiki-link-resolver"
import { createSupabaseBrowserClient } from "@/lib/supabase/client"

/**
 * Document 詳細・編集プレビューで [[wiki リンク]] を本人の Document に解決する。
 * 索引はログイン中のアカウントに結び付ける（切替・サインアウトで捨てて取り直す。古い応答は使わない）。
 * 取れないあいだ・失敗したときは、PR1 と同じ未解決の表示。
 */
export function useDocumentWikiLinks(enabled: boolean, sourcePath: string | null): ObsidianSyntaxOptions | undefined {
  const [index, setIndex] = useState<LinkIndexState<DocumentLinkEntry>>(null)

  useEffect(() => {
    if (!enabled) return
    const store = createLinkIndexStore<DocumentLinkEntry>({
      readOwner: () => readFreshBrowserSessionUserId(),
      fetchForOwner: async (ownerId) => {
        const result = await fetchDocumentLinkIndex(ownerId)
        return Array.isArray(result.documents) ? result.documents : []
      },
      onChange: setIndex,
    })
    void store.start()
    const { data: listener } = createSupabaseBrowserClient().auth.onAuthStateChange((_event, session) => {
      store.setOwner(session?.user?.id ?? null)
    })
    return () => {
      store.dispose()
      listener.subscription.unsubscribe()
      setIndex(null)
    }
  }, [enabled])

  return useMemo(() => {
    if (!enabled) return undefined
    if (!index) return DOCUMENT_OBSIDIAN_SYNTAX
    return createWikiLinkOptions(index.entries, sourcePath)
  }, [enabled, index, sourcePath])
}
