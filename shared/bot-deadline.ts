/** Display guidance in JST; datetime-local values still use the device zone. */
export function formatBotDeadlineJst(iso: string): string {
  return new Intl.DateTimeFormat("ja-JP", { timeZone: "Asia/Tokyo", month: "long", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(Math.ceil(Date.parse(iso) / 60_000) * 60_000)) + "（日本時間）"
}
export function botDeadlineErrorMessage(min?: string): string {
  return min && Number.isFinite(Date.parse(min))
    ? `完了希望日時は最短の目安 ${formatBotDeadlineJst(min)} 以降、7日以内にしてください。`
    : "完了希望日時は現在より後、7日以内にしてください。"
}
