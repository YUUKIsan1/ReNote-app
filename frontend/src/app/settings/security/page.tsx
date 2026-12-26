"use client"

import { useEffect, useState } from "react"
import Link from "next/link"
import { ChevronRight, LockKeyhole } from "lucide-react"
import { ChannelScreenHeader } from "@/components/channels/ChannelScreenHeader"
import { AppLockSettings } from "@/components/security/AppLockSettings"
import { RetryLabel } from "@/components/common/ActionFeedback"
import { SheetOwner as PrivateOwner } from "@/components/sheets/SheetOwner"
import { apiFetchForOwner } from "@/lib/api/client"

type ProtectedItem = { kind: "document" | "memo"; id: string; title: string }

export default function SecurityPage() {
  return <PrivateOwner>{owner => <ProtectedList key={owner} owner={owner} />}</PrivateOwner>
}

function ProtectedList({ owner }: { owner: string }) {
  const [items, setItems] = useState<ProtectedItem[]>()
  const [failed, setFailed] = useState(false)
  const [revision, setRevision] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    apiFetchForOwner<{ items: ProtectedItem[] }>("/api/v1/content-protection", owner, { cache: "no-store", signal })
      .then(data => { if (!signal.aborted) setItems(data.items) })
      .catch(() => { if (!signal.aborted) setFailed(true) })
    return () => controller.abort()
  }, [owner, revision])
  return <main className="mx-auto w-full max-w-3xl px-5 py-6 sm:py-8">
    <ChannelScreenHeader backHref="/settings" backLabel="設定" title="セキュリティ" />
    <AppLockSettings owner={owner} />
    <h2 className="mt-8 font-semibold text-text-primary">保護中のドキュメント・メモ</h2>
    <p className="mt-2 text-sm leading-6 text-text-secondary">本文は暗号化されています。認証アプリで確認すると、10分間開けます。</p>
    <div className="mt-5">
      {failed ? <button type="button" className="action-secondary" onClick={() => { setFailed(false); setRevision(n => n + 1) }}><RetryLabel /></button>
        : !items ? <div className="h-32 animate-pulse rounded-lg bg-secondary" aria-label="読み込み中" />
        : !items.length ? <p className="text-sm text-text-muted">保護中の項目はありません。</p>
        : <ul className="divide-y divide-border-default rounded-xl border border-border-default bg-card">
          {items.map(item => <li key={item.kind + item.id}>
            <Link className="flex min-h-14 items-center gap-3 p-4 hover:bg-hover" href={`/${item.kind}s/${item.id}`}>
              <LockKeyhole size={18} className="shrink-0 text-brand" aria-hidden />
              <span className="min-w-0 flex-1 break-words text-sm text-text-primary">
                <span className="mb-1 block text-xs text-text-muted">{item.kind === "memo" ? "メモ" : "ドキュメント"}</span>
                {item.title}
              </span>
              <ChevronRight size={16} className="shrink-0 text-text-muted" aria-hidden />
            </Link>
          </li>)}
        </ul>}
    </div>
  </main>
}
