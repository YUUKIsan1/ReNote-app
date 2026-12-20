import { ChannelScreenHeader } from "@/components/channels/ChannelScreenHeader"
import { ContactOptionsDialog } from "@/components/feedback/ContactOptionsDialog"

export default function SettingsFeedbackPage() {
  return (
    <main className="mx-auto w-full max-w-3xl px-5 py-6 sm:py-8">
      <ChannelScreenHeader backHref="/settings" backLabel="設定" title="問い合わせ" />
      <div className="mt-8">
        <section className="rounded-md border border-border-default bg-card p-4" id="settings-feedback">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="text-sm font-semibold text-text-primary">ReNoteへ問い合わせる</p>
              <p className="mt-1 text-xs leading-5 text-text-muted">
                欲しい機能のアイデアや、問題の状況を運営へ送れます。
              </p>
            </div>
            <ContactOptionsDialog />
          </div>
        </section>
      </div>
    </main>
  )
}
