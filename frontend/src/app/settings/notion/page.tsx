import { ChannelScreenHeader } from "@/components/channels/ChannelScreenHeader"
import { NotionIntegrationPanel } from "@/components/settings/NotionIntegrationPanel"

export default function SettingsNotionPage() {
  return (
    <main className="mx-auto w-full max-w-3xl px-5 py-6 sm:py-8">
      <ChannelScreenHeader backHref="/settings" backLabel="設定" title="Notion連携" />
      <div className="mt-8">
        <NotionIntegrationPanel />
      </div>
    </main>
  )
}
