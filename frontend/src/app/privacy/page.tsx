import type { Metadata } from "next"
import { PublicDocumentPage, PublicDocumentSection } from "@/components/legal/PublicDocumentPage"

export const metadata: Metadata = { title: "プライバシーポリシー | ReNote" }

export default function PrivacyPage() {
  return (
    <PublicDocumentPage
      description="ReNoteにおける利用者情報の取り扱いと、公開・広告に関する境界を説明します。"
      title="プライバシーポリシー"
      updatedAt="2026年10月25日"
    >
      <PublicDocumentSection title="取得する情報">
        <p>アカウント情報、利用者が作成・公開するコンテンツ、問い合わせ内容、サービス利用時の端末・アクセス情報を、サービス提供に必要な範囲で取得します。</p>
      </PublicDocumentSection>
      <PublicDocumentSection title="利用目的">
        <p>本人確認、データ保存、公開機能、問い合わせ対応、不正利用防止、品質・安全性の改善のために利用します。目的を超えて利用する場合は、必要な案内または同意取得を行います。</p>
      </PublicDocumentSection>
      <PublicDocumentSection title="外部サービス">
        <p>認証・データ保存、ホスティング、問い合わせフォーム、利用者が選択した外部連携のため、必要な情報を各サービス事業者へ送信する場合があります。外部連携は利用者の操作または設定に基づきます。</p>
      </PublicDocumentSection>
      <PublicDocumentSection title="外部Bot連携（提供時）">
        <p>外部Bot連携は、利用者が接続先と権限を確認して許可した場合に利用できます。許可した範囲で、Botの要求に応じて、本人所有のプロジェクト名、タスクのタイトル・状態・予定、再開状況などの必要最小限の情報を接続先へ送信します。読み取りツールはメモ・ドキュメントの本文を返しません。</p>
        <p>書き込み機能を提供する場合は、許可した外部Botからの下書き作成や限定したタスク状態の変更を受け付け、操作結果のID・状態・version・リンクを返します。公開・承認・削除・共有はBotに許可しません。接続の管理と操作の監査に必要な最小限の記録を保持します。</p>
        <p>接続を取り消すと、その接続による新たな参照・変更を停止します。すでに接続先へ送信された情報や会話履歴が自動的に削除されるわけではありません。接続先での保存期間、学習利用、処理地域、削除方法は、そのサービスの規約・プライバシーポリシーを確認してください。</p>
      </PublicDocumentSection>
      <PublicDocumentSection title="Bot操作の監査記録（書き込み機能の提供時）">
        <p>書き込み機能を提供する場合は、下書きの作成やタスク状態の変更が成功した際に、操作したアカウント、Bot接続、操作対象、操作の種類・結果、リクエストの識別情報、記録時刻などを必要最小限の監査記録として保存します。この監査記録にコンテンツのタイトル・本文、メールアドレス、認証トークンは保存しません。</p>
        <p>監査記録は、操作を記録した時点から365日を保持の基準とし、期限を過ぎた記録を日次処理で順次削除します。処理待ちや障害により、削除が遅れる場合があります。</p>
        <p>退会時は、監査記録からアカウントへの直接の参照を取り除きます。操作の事実、操作対象・Bot接続・リクエストの識別情報、記録時刻などは保持期間に従って残ります。残る識別情報も個人情報として管理します。</p>
        <p>この保持期間と日次削除の対象は、運用中のデータベースにある監査記録です。バックアップ内の情報の保持・削除は、別に管理します。</p>
      </PublicDocumentSection>
      <PublicDocumentSection title="広告・Cookie">
        <p>広告配信を開始する場合は、Google AdSense等の第三者配信事業者がCookieや端末情報を利用することがあります。同意が必要な地域では、選択が確定する前に広告リクエストを行いません。</p>
        <p>広告配信の開始前に、利用する事業者、拒否・変更方法をこのページで案内します。</p>
      </PublicDocumentSection>
      <PublicDocumentSection title="保存期間・削除">
        <p>情報は利用目的と運用上必要な期間だけ保持します。アカウント削除後も、法令対応、不正利用防止、バックアップ更新に必要な範囲で一定期間保持する場合があります。</p>
      </PublicDocumentSection>
      <PublicDocumentSection title="お問い合わせ">
        <p>情報の確認・訂正・削除などの相談は、お問い合わせページからご連絡ください。</p>
      </PublicDocumentSection>
    </PublicDocumentPage>
  )
}
