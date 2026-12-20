import { ChannelScreenHeader } from "@/components/channels/ChannelScreenHeader"
import { AccountSettingsPanel } from "@/components/settings/AccountSettingsPanel"

export default function SettingsAccountPage() {
  return (
    <main className="mx-auto w-full max-w-3xl px-5 py-6 sm:py-8">
      <ChannelScreenHeader backHref="/settings" backLabel="設定" title="アカウント" />
      <div className="mt-8">
        <AccountSettingsPanel />
      </div>
    </main>
  )
}
