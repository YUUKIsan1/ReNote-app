"use client"

import { useParams, useRouter } from "next/navigation"
import { useEffect, useState } from "react"
import { Trash2 } from "lucide-react"
import { ChannelForm } from "@/components/channels/ChannelForm"
import { ChannelScreenHeader } from "@/components/channels/ChannelScreenHeader"
import { useConfirmDialog } from "@/components/common/ConfirmDialogProvider"
import { deleteChannel, fetchChannel, updateChannel } from "@/lib/api/channels"
import type { Channel, ChannelFormValues } from "@/types/channel"

export function ChannelEditClient() {
  const params = useParams<{ slug: string }>()
  const router = useRouter()
  const confirmDelete = useConfirmDialog()
  const slug = params.slug
  const [channel, setChannel] = useState<Channel | null>(null)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    let active = true
    fetchChannel(slug)
      .then((data) => {
        if (active) setChannel(data)
      })
      .finally(() => {
        if (active) setLoading(false)
      })

    return () => {
      active = false
    }
  }, [slug])

  async function handleSubmit(values: ChannelFormValues) {
    const updated = await updateChannel(slug, values)
    router.push(`/channels/${updated.slug}`)
  }

  async function handleDelete() {
    if (!channel) return
    const confirmed = await confirmDelete({
      title: `#${channel.name} を削除しますか？`,
      description: "チャンネルを削除しても、メモ本体は残ります。",
    })
    if (!confirmed) return
    await deleteChannel(channel.slug)
    router.push("/channels")
  }

  return (
    <main className="mx-auto flex min-h-[calc(100dvh-8rem)] w-full max-w-[720px] flex-col px-5 py-6 md:px-8">
      <ChannelScreenHeader
        actions={
          channel ? (
            <button
              className="inline-flex h-10 items-center gap-2 rounded-md border border-status-failed/25 px-3 text-sm font-semibold text-status-failed transition-colors hover:bg-status-failed/10"
              onClick={() => void handleDelete()}
              type="button"
            >
              <Trash2 className="h-4 w-4" />
              削除
            </button>
          ) : null
        }
        backHref={channel ? `/channels/${channel.slug}` : "/channels"}
        backLabel="Channelへ戻る"
        title="Channelを編集"
      />

      <div className="mt-8 flex flex-1 flex-col">
        {loading ? (
          <div className="h-40 rounded-2xl bg-card" />
        ) : channel ? (
          <ChannelForm initialChannel={channel} onSubmit={handleSubmit} submitLabel="保存する" />
        ) : (
          <p className="rounded-lg border border-border-default bg-card p-8 text-center text-sm text-text-muted">
            チャンネルが見つかりません
          </p>
        )}
      </div>
    </main>
  )
}
