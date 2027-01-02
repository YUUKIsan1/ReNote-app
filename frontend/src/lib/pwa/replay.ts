import type { OutboxEntry } from "./outbox-flush.ts"
import type { ServerVersion } from "./offline-views.ts"

export type Latest = {
  document?: { title: string; body: string; updated_at: string; locked?: boolean; protection_enabled?: boolean; content_format?: string }
  task?: { title: string; status: string; status_option?: { id: string; name: string } | null }
}
type Read = (path: string, owner: string) => Promise<Latest>

export async function latestVersion(item: OutboxEntry, read: Read): Promise<ServerVersion> {
  if (!item.userId) throw new Error("ログインが必要です")
  const data = await read(item.path.replace(/\/transition$/, ""), item.userId)
  const doc = data.document
  if (doc && !doc.protection_enabled && !doc.locked && doc.content_format !== "sheet" && doc.updated_at) {
    return { text: doc.title + "\n" + doc.body, updatedAt: doc.updated_at }
  }
  const task = data.task
  if (task) return { text: task.title + "\n" + (task.status_option?.name ?? task.status), status: task.status, option: task.status_option?.id ?? null }
  throw new Error("最新の状態を取得できません")
}

export async function replay(item: OutboxEntry, read: Read, send: () => Promise<unknown>) {
  try {
    if (item.method === "PATCH") {
      const version = await latestVersion(item, read)
      const expected = JSON.parse(item.body).document?.expected_updated_at
      const matches = version.status
        ? version.status === item.previousStatus && version.option === item.previousOption
        : !!expected && version.updatedAt === expected
      if (!matches) return { ok: false, retryable: false, error: "conflict" } as const
    }
    await send()
    return { ok: true } as const
  } catch (error) {
    const e = error as { status?: number; error?: { code?: string } }
    if (e.status === 409 && e.error?.code === "document_conflict")
      return { ok: false, retryable: false, error: "conflict" } as const
    throw error
  }
}
