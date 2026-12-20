import { BotConsentClient } from "@/components/bot/BotConsentClient"
import { isBotRequestId } from "@/lib/bot/contracts"
export const dynamic = "force-dynamic"
export const metadata = {
  title: "Bot接続の確認 | ReNote",
  referrer: "no-referrer",
} as const
export default async function BotConsentPage({
  searchParams,
}: {
  searchParams: Promise<{ request?: string | string[] }>
}) {
  const request = (await searchParams).request
  return (
    <BotConsentClient requestId={isBotRequestId(request) ? request : null} />
  )
}
