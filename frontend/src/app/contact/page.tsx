import type { Metadata } from "next"
import { ExternalLink, Mail } from "lucide-react"
import { PublicDocumentPage, PublicDocumentSection } from "@/components/legal/PublicDocumentPage"
import { getErrorReportFormUrl } from "@/lib/error-report"
import { getFeatureRequestFormUrl } from "@/lib/feature-request"

export const metadata: Metadata = { title: "お問い合わせ | ReNote" }

export default function ContactPage() {
  const errorReportUrl = getErrorReportFormUrl()
  const featureRequestUrl = getFeatureRequestFormUrl()

  return (
    <PublicDocumentPage
      description="不具合、機能提案、プライバシーや規約に関する相談を受け付けます。"
      title="お問い合わせ"
    >
      <PublicDocumentSection title="メール">
        <a className="inline-flex items-center gap-2 text-text-primary underline decoration-border-default underline-offset-4 hover:text-brand focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40" href="mailto:support@renote.app">
          <Mail aria-hidden className="h-4 w-4" />
          support@renote.app
        </a>
      </PublicDocumentSection>
      <PublicDocumentSection title="フォーム">
        <div className="grid gap-3 sm:grid-cols-2">
          {errorReportUrl ? <ContactLink href={errorReportUrl} label="問題を報告する" /> : null}
          {featureRequestUrl ? <ContactLink href={featureRequestUrl} label="機能を提案する" /> : null}
        </div>
      </PublicDocumentSection>
      <PublicDocumentSection title="送信前の確認">
        <p>パスワード、認証コード、秘密鍵などの機密情報は送らないでください。返信に必要な場合を除き、個人情報の記載は最小限にしてください。</p>
      </PublicDocumentSection>
    </PublicDocumentPage>
  )
}

function ContactLink({ href, label }: { href: string; label: string }) {
  return (
    <a className="flex min-h-12 items-center justify-between gap-3 rounded-md border border-border-default bg-card px-4 py-3 text-sm font-semibold text-text-primary transition-colors hover:border-brand/40 hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40" href={href} rel="noreferrer" target="_blank">
      {label}
      <ExternalLink aria-hidden className="h-4 w-4 text-text-muted" />
    </a>
  )
}
