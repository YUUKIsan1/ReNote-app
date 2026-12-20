"use client"

export type DocumentDraftFields = {
  title?: string; documentType?: import("@/types/document").DocumentType; projectId?: string
  excerpt?: string; slideUrl?: string; shipOn?: string; targetFolderId?: string | null; baseUpdatedAt?: string | null
}
export function DocumentDraftRecovery({ savedAt, newer, onRestore, onDiscard }: {
  savedAt: number; newer?: boolean; onRestore: () => void; onDiscard: () => void
}) {
  return <section className="mx-auto my-4 max-w-3xl rounded-lg border border-border-default bg-card p-4 text-sm" aria-label="書きかけの復元">
    <p className="font-semibold text-text-primary">保存されていない書きかけがあります（{new Date(savedAt).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo" })}）</p>
    {newer && <p className="mt-2 text-text-secondary">保存済みのドキュメントは書きかけの元の版から更新されています。復元しても保存済みの内容は上書きしません。保存前に最新の内容を確認してください。</p>}
    <div className="mt-3 flex flex-wrap gap-2">
      <button type="button" className="min-h-11 rounded-md bg-brand px-4 font-semibold text-brand-foreground" onClick={onRestore}>復元する</button>
      <button type="button" className="min-h-11 rounded-md border border-border-default px-4 text-text-secondary" onClick={onDiscard}>破棄する</button>
    </div>
  </section>
}
