import type { Metadata } from "next"
import { PublicDocumentPage, PublicDocumentSection } from "@/components/legal/PublicDocumentPage"

export const metadata: Metadata = { title: "利用規約 | ReNote" }

export default function TermsPage() {
  return (
    <PublicDocumentPage
      description="ReNoteを安心して利用するための基本条件と、公開コンテンツに関する責任範囲を定めます。"
      title="利用規約"
    >
      <PublicDocumentSection title="適用">
        <p>本規約はReNoteの利用に適用されます。利用者は、本規約とサービス内で案内するルールを確認したうえで利用します。</p>
      </PublicDocumentSection>
      <PublicDocumentSection title="アカウント">
        <p>利用者は正確な情報を登録し、認証情報を安全に管理してください。アカウントを第三者へ不正に利用させることはできません。</p>
      </PublicDocumentSection>
      <PublicDocumentSection title="コンテンツと公開">
        <p>作成したコンテンツの権利は利用者に帰属します。公開操作を行ったコンテンツは、インターネット上で閲覧されることを理解したうえで公開してください。</p>
        <p>ReNoteはサービス提供・表示・バックアップに必要な範囲でコンテンツを取り扱います。</p>
      </PublicDocumentSection>
      <PublicDocumentSection title="禁止事項">
        <p>法令や第三者の権利を侵害する行為、不正アクセス、サービス運営の妨害、虚偽・有害なコンテンツの公開、広告ポリシーに違反する利用を禁止します。</p>
      </PublicDocumentSection>
      <PublicDocumentSection title="公開停止・利用制限">
        <p>規約、法令、第三者の権利、広告・配信ポリシーに抵触する可能性がある場合、確認のためコンテンツの公開停止または利用制限を行うことがあります。</p>
      </PublicDocumentSection>
      <PublicDocumentSection title="サービス変更・免責">
        <p>安全性や品質向上のためサービス内容を変更する場合があります。合理的な範囲で安定提供に努めますが、すべての障害やデータ消失を完全に防ぐことは保証しません。</p>
      </PublicDocumentSection>
      <PublicDocumentSection title="お問い合わせ">
        <p>本規約に関する連絡は、お問い合わせページから受け付けます。</p>
      </PublicDocumentSection>
    </PublicDocumentPage>
  )
}
