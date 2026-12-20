import Link from "next/link"
import { BOT_BUTTON, isBotRequestId } from "@/lib/bot/contracts"
import { ChannelScreenHeader } from "@/components/channels/ChannelScreenHeader"
import { BotConnectionsPanel } from "@/components/bot/BotConnectionsPanel"
export const dynamic = "force-dynamic"
export const metadata = {
  title: "Bot接続 | ReNote",
  referrer: "no-referrer",
} as const
export default async function BotSettingsPage({
  searchParams,
}: {
  searchParams: Promise<{ request?: string | string[] }>
}) {
  const request = (await searchParams).request
  return (
    <main className="mx-auto w-full max-w-xl px-5 pt-6 pb-[calc(7rem+env(safe-area-inset-bottom))] sm:pt-8">
      <ChannelScreenHeader
        backHref="/settings"
        backLabel="設定"
        title="Bot接続"
      />
      <div className="mt-8">
        <BotConnectionsPanel
          requestId={isBotRequestId(request) ? request : null}
        />
      </div>
      {isBotRequestId(request) && (
        <Link
          href={`/oauth/bot/consent?request=${request}`}
          prefetch={false}
          className={`${BOT_BUTTON} mt-6 w-full border border-border-default hover:bg-hover`}
        >
          接続内容の確認に戻る
        </Link>
      )}
    </main>
  )
}
