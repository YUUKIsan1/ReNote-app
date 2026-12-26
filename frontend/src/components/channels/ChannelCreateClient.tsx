"use client"

import Link from "next/link"
import { useRouter } from "next/navigation"
import { ChevronLeft } from "lucide-react"
import { ChannelForm } from "@/components/channels/ChannelForm"
import { createChannel } from "@/lib/api/channels"
import type { ChannelFormValues } from "@/types/channel"

export function ChannelCreateClient() {
  const router = useRouter()

  async function handleSubmit(values: ChannelFormValues) {
    const channel = await createChannel(values)
    router.push(`/channels/${channel.slug}?created=1`)
  }

  return (
    <main className="mx-auto flex min-h-[calc(100dvh-8rem)] w-full max-w-[720px] flex-col px-5 py-6 pb-28 md:px-8 md:pb-6">
      <Link
        className="inline-flex items-center gap-1 text-sm text-text-secondary transition-colors hover:text-text-primary"
        href="/channels"
      >
        <ChevronLeft aria-hidden className="h-4 w-4" />
        Channel
      </Link>
      <h1 className="mt-5 text-xl font-semibold text-text-primary">新しいChannel</h1>
      <h2 className="mt-6 text-lg font-semibold text-text-primary">何に取り組む場所ですか？</h2>
      <p className="mt-2 text-sm leading-6 text-text-secondary">
        会話の場ではなく、目標を宣言して集中するための場所です。
      </p>
      <div className="mt-8 flex flex-1 flex-col">
        <ChannelForm mode="create" onSubmit={handleSubmit} submitLabel="Channelを作成" />
      </div>
    </main>
  )
}
