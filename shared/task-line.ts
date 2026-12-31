export type LineProject = { id: string; name: string }
export type Priority = "高" | "中" | "低"
export type LineFields = { title: string; projectId: string; date: string; priority: Priority | "" }
export type OptionalFields = Partial<Pick<LineFields, "priority" | "date" | "projectId">>

const weekdays = "日月火水木金土"
const iso = (date: Date) => date.toISOString().slice(0, 10)

export function tokyoDay(now = Date.now()) {
  return iso(new Date(now + 9 * 3600000))
}

function dateFor(token: string, day: string) {
  const base = new Date(day + "T00:00:00Z")
  if (token.includes("/")) {
    const [month, date] = token.split("/").map(Number)
    let year = base.getUTCFullYear()
    if (month < base.getUTCMonth() + 1 || (month === base.getUTCMonth() + 1 && date < base.getUTCDate())) year++
    const target = new Date(Date.UTC(year, month - 1, date))
    return target.getUTCMonth() === month - 1 && target.getUTCDate() === date ? iso(target) : ""
  }
  const weekday = weekdays.indexOf(token.at(-2) === "曜" ? token.at(-3)! : token.at(-2)!)
  const today = base.getUTCDay()
  const days =
    token === "今日"
      ? 0
      : token === "明日"
        ? 1
        : token.startsWith("来週")
          ? 7 - ((today + 6) % 7) + ((weekday + 6) % 7)
          : (weekday - today + 7) % 7
  base.setUTCDate(base.getUTCDate() + days)
  return iso(base)
}

// Remove only unambiguous tokens. Keep the rest verbatim, including URLs
// and duplicate names, for the person reviewing the task.
export function parseTaskLine(raw: string, projects: LineProject[], day = tokyoDay()) {
  const fields: LineFields = { title: "", date: "", priority: "", projectId: "" }
  const unresolved: (keyof OptionalFields)[] = []
  const removed: [number, number][] = []
  function take(key: keyof OptionalFields, pattern: RegExp, resolve: (token: string) => string, hint?: RegExp) {
    const matches = [...raw.matchAll(pattern)]
    if (!matches.length && !hint?.test(raw)) return
    const match = matches.length === 1 ? matches[0] : undefined
    const value = match && resolve(match[1].normalize("NFKC"))
    if (!match || !value) {
      unresolved.push(key)
      return
    }
    if (key === "priority") fields.priority = value as Priority
    else fields[key] = value
    removed.push([match.index, match[0].length])
  }
  take(
    "projectId",
    /(?<!\S)[#＃]([^\s#＃]+)/gu,
    (name) => {
      const choices = projects.filter((p) => p.name.normalize("NFKC") === name)
      return choices.length === 1 ? choices[0].id : ""
    },
    /プロジェクト(?:で|の|に)/u,
  )
  take("priority", /(?<!\S)[!！]([高中低])(?=\s|$)/gu, (word) => word, /優先|急ぎ|至急|早め|緊急|後回し/u)
  take(
    "date",
    /(?<!\S)(今日|明日|(?:来週の?)?[月火水木金土日]曜日?|[0-9０-９]{1,2}[/／][0-9０-９]{1,2})(?:中に?|までに?|に|(?=\s|$))/gu,
    (token) => dateFor(token, day),
    /来週|今週|明後日|月末|週末|期限|までに/u,
  )
  let title = raw
  for (const [start, length] of removed.sort((a, b) => b[0] - a[0]))
    title = title.slice(0, start) + title.slice(start + length)
  return { ...fields, title: title.trim().replace(/[ \t　]{2,}/gu, " "), unresolved }
}
