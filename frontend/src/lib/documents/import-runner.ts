import type { ImportItem, ImportSkip } from "./obsidian-import.ts"

/**
 * （review）: 取り込みのバッチ送信を、ファイルを選んだときのアカウントに固定して順に行う。
 * - 各バッチは ownerId を付けて送る（送信側で今のセッションと違えば送らない）。
 * - isActive() が false になったら（アカウント切替・サインアウト・選び直し）次のバッチを送らず、
 *   返ってきた応答も結果に入れない。
 * React に依存しない（テストしやすいように画面から分けている）。
 */
export type ImportBatchResponse = { created: { path: string; id: string }[]; skipped: ImportSkip[] }
export type ImportRunResult =
  | { status: "done"; created: ImportBatchResponse["created"]; skipped: ImportSkip[] }
  | { status: "aborted" }

export async function runImportBatches(options: {
  ownerId: string
  batches: ImportItem[][]
  initialSkipped: ImportSkip[]
  isActive: () => boolean
  send: (ownerId: string, batch: ImportItem[]) => Promise<ImportBatchResponse>
  onProgress?: (done: number) => void
  onBatchError?: (error: unknown) => void
}): Promise<ImportRunResult> {
  const created: ImportBatchResponse["created"] = []
  const skipped: ImportSkip[] = [...options.initialSkipped]
  let done = 0
  for (const batch of options.batches) {
    if (!options.isActive()) return { status: "aborted" }
    try {
      const response = await options.send(options.ownerId, batch)
      if (!options.isActive()) return { status: "aborted" }
      created.push(...response.created)
      skipped.push(...response.skipped)
    } catch (error) {
      if (!options.isActive()) return { status: "aborted" }
      options.onBatchError?.(error)
      skipped.push(...batch.map((item) => ({ path: item.path, reason: "failed" as const })))
    }
    done += batch.length
    options.onProgress?.(done)
  }
  if (!options.isActive()) return { status: "aborted" }
  return { status: "done", created, skipped }
}

/**
 * re-review: ファイル選択直後の本人確認（owner 未確定）の待ち時間も、認証イベントに結び付ける。
 * observe() は認証イベントごとに呼び、ユーザーが変わったかを返す。
 * - "first": 最初の通知（前の通知がない。INITIAL_SESSION など）。基準として記録する。
 * - "changed": 前の通知と違う人・サインアウト。世代を進める。
 * - null: 同じ人（token 更新など）。
 * owner 未確定の待ち時間に届いた通知は、最初の通知でも採用しない（resolveImportOwner が捨てる）。
 * owner 確定後の最初の通知は、同じ人なら継続し、違う人なら accepts() で捨てる。
 */
export type OwnerNotice = "first" | "changed" | null

export function createImportOwnerGuard() {
  let lastUser: string | null | undefined
  let epoch = 0
  // 人が変わった通知（最初の通知を含む）の回数。owner 確認待ちの間に増えたら、その確認結果は使わない。
  let notices = 0
  return {
    observe(user: string | null): OwnerNotice {
      if (lastUser === user) return null
      const first = lastUser === undefined
      lastUser = user
      notices += 1
      if (first) return "first"
      epoch += 1
      return "changed"
    },
    begin(): number {
      return epoch
    },
    noticeCount(): number {
      return notices
    },
    accepts(token: number, owner: string): boolean {
      return token === epoch && (lastUser === undefined || lastUser === owner)
    },
  }
}

export type ImportOwnerGuard = ReturnType<typeof createImportOwnerGuard>

export async function resolveImportOwner(
  guard: ImportOwnerGuard,
  readOwner: () => Promise<string | null>,
): Promise<{ status: "ok"; owner: string; token: number } | { status: "aborted" } | { status: "signed_out" }> {
  const token = guard.begin()
  const noticesAtStart = guard.noticeCount()
  const owner = await readOwner()
  // 確認待ちの間に人が変わった通知が来たら（最初の通知でも）、どちらの人の操作か決められないので捨てる。
  if (token !== guard.begin() || noticesAtStart !== guard.noticeCount()) return { status: "aborted" }
  if (!owner) return { status: "signed_out" }
  if (!guard.accepts(token, owner)) return { status: "aborted" }
  return { status: "ok", owner, token }
}
