export function BotRequestPendingGuide({ notificationAccepted = false }: { notificationAccepted?: boolean }) {
  return <div className="space-y-2 text-sm leading-6 text-text-secondary" aria-label="未処理の依頼の進め方">
    <p>Botが取得し、結果をReNoteへ保存するまで未処理です。</p>
    <p>{notificationAccepted
      ? "通知の受付記録があります。作業の完了ではありません。"
      : "自動通知の受付は確認できていません。依頼先のアプリで確認してください。"}</p>
  </div>
}
