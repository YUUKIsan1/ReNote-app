import Link from "next/link"
import { ChannelScreenHeader } from "@/components/channels/ChannelScreenHeader"
import { PushNotificationSettings } from "@/components/settings/PushNotificationSettings"

export default function SettingsNotificationsPage() {
  return (
    <main className="mx-auto w-full max-w-3xl px-5 py-6 sm:py-8">
      <ChannelScreenHeader backHref="/settings" backLabel="設定" title="通知" />
      <div className="mt-8">
        <PushNotificationSettings />
        <p className="mt-3 text-xs leading-5 text-text-muted">
          記録リマインドの時刻設定は{" "}
          <Link
            className="font-semibold text-text-secondary underline-offset-2 hover:text-text-primary hover:underline"
            href="/journal#journal-reminder-heading"
          >
            ジャーナル
          </Link>
          から変更できます。
        </p>
      </div>
    </main>
  )
}
