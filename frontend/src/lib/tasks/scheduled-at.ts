/** datetime-local is a wall-clock value in the user's device timezone. */
export function serializeTaskScheduledAt(value: string): string {
  if (!value.trim()) return ""
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,6}))?)?(Z|[+-]\d{2}:\d{2})?$/.exec(value)
  if (!match) throw new Error("期限に有効な日時を入力してください")
  const [, y, mo, d, h, mi, sec = "0", , zone] = match
  const [year, month, day, hour, minute, second] = [y, mo, d, h, mi, sec].map(Number)
  if (year < 1 || month < 1 || month > 12 || day < 1 || day > new Date(year, month, 0).getDate() || hour > 23 || minute > 59 || second > 59) {
    throw new Error("期限に有効な日時を入力してください")
  }
  const date = new Date(value)
  if (!Number.isFinite(date.getTime()) || (!zone && (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day || date.getHours() !== hour || date.getMinutes() !== minute || date.getSeconds() !== second))) {
    throw new Error("期限に有効な日時を入力してください")
  }
  return date.toISOString()
}
