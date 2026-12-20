import Link from "next/link"
import { Check, ChevronLeft, Timer } from "lucide-react"
import { ChannelInviteShareRow } from "@/components/channels/ChannelInviteShareRow"
import type { Channel } from "@/types/channel"

export function ChannelCreatedClient({ channel }: { channel: Channel }) {
  return (
    <main className="mx-auto flex min-h-[calc(100dvh-8rem)] w-full max-w-[720px] flex-col px-5 py-6 md:px-8">
      <div className="flex items-center justify-between gap-3">
        <Link
          className="inline-flex items-center gap-1 text-sm text-text-secondary transition-colors hover:text-text-primary"
          href="/channels"
        >
          <ChevronLeft aria-hidden className="h-4 w-4" />
          Channel
        </Link>
        {channel.current_user_role === "owner" ? (
          <Link
            className="text-sm font-semibold text-brand transition-colors hover:text-brand-hover"
            href={`/channels/${channel.slug}/edit`}
          >
            編集
          </Link>
        ) : null}
      </div>

      <div className="mt-8 flex items-start gap-3">
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-brand text-brand-foreground">
          <Check aria-hidden className="h-5 w-5" />
        </span>
        <div className="min-w-0">
          <h1 className="text-xl font-semibold text-text-primary">Channelを作成しました</h1>
          <p className="mt-2 text-sm leading-6 text-text-muted">
            最初の宣言を決めたら、すぐに集中を始められます。
          </p>
        </div>
      </div>

      <section className="mt-6 rounded-2xl bg-card px-4 py-4">
        <p className="text-xs font-semibold text-text-muted">最初の宣言</p>
        <h2 className="mt-2 text-base font-semibold text-text-primary">{channel.name}</h2>
        <p className="mt-2 text-sm leading-6 text-text-secondary">
          {channel.description || "宣言はあとからChannelの画面で残せます。"}
        </p>
        <p className="mt-3 text-xs leading-5 text-text-muted">
          集中を始めると、この宣言が自分と仲間の画面に表示されます。
        </p>
      </section>

      <Link
        className="mt-6 inline-flex h-12 w-full items-center justify-center gap-2 rounded-2xl bg-brand text-sm font-semibold text-brand-foreground transition-colors hover:bg-brand-hover"
        href={`/channels/${channel.slug}/focus`}
      >
        <Timer aria-hidden className="h-4 w-4" />
        集中を始める
      </Link>

      <section className="mt-8">
        <h2 className="text-sm font-semibold text-text-primary">仲間を招待する</h2>
        <ChannelInviteShareRow slug={channel.slug} />
        <Link
          className="mt-5 inline-flex w-full justify-center text-sm font-semibold text-text-secondary transition-colors hover:text-text-primary"
          href={`/channels/${channel.slug}`}
        >
          招待はあとで行う
        </Link>
      </section>
    </main>
  )
}
