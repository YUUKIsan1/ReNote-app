import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import { describe, it } from "node:test"

// Home は「続きから」と「お知らせ」だけ。Home を開いたときに外した機能の API を呼ばない。
const SRC = new URL("../../", import.meta.url)
const PAGE = "app/dashboard/page.tsx"

function read(path: string): string {
  return readFileSync(new URL(path, SRC), "utf8")
}

function resolveAlias(specifier: string): string | null {
  if (!specifier.startsWith("@/")) return null
  const base = specifier.slice(2)
  for (const candidate of [`${base}.tsx`, `${base}.ts`, `${base}/index.ts`, `${base}/index.tsx`]) {
    if (existsSync(new URL(candidate, SRC))) return candidate
  }
  return null
}

type NamedImport = { from: string; names: string[] }

function imports(source: string): NamedImport[] {
  const result: NamedImport[] = []
  for (const match of source.matchAll(/import\s+(?:type\s+)?([\s\S]*?)\s+from\s+"([^"]+)"/g)) {
    const clause = match[1]
    const names = [...clause.matchAll(/\{([\s\S]*?)\}/g)]
      .flatMap((group) => group[1].split(","))
      .map((name) => name.trim().replace(/^type\s+/, "").split(/\s+as\s+/)[0])
      .filter(Boolean)
    result.push({ from: match[2], names })
  }
  // dynamic(() => import("@/..."))
  for (const match of source.matchAll(/import\(\s*"([^"]+)"\s*\)/g)) result.push({ from: match[1], names: ["*"] })
  return result
}

// page.tsx から import をたどり、lib/api 以外のファイルが lib/api から取り込む名前を集める。
// lib/api のモジュール同士の import は呼び出しではないので、そこでは止める。
function reachableApiImports(entry: string) {
  const seen = new Set<string>()
  const files: string[] = []
  const api = new Map<string, Set<string>>()
  const queue = [entry]
  while (queue.length > 0) {
    const file = queue.shift() as string
    if (seen.has(file)) continue
    seen.add(file)
    files.push(file)
    for (const { from, names } of imports(read(file))) {
      const resolved = resolveAlias(from)
      if (!resolved) continue
      if (resolved.startsWith("lib/api/")) {
        const set = api.get(resolved) ?? new Set<string>()
        for (const name of names) set.add(name)
        api.set(resolved, set)
        continue
      }
      queue.push(resolved)
    }
  }
  return { files, api }
}

const REMOVED_COMPONENTS = ["TodayHome", "MemoInput", "HomePreviewBoard", "HomePreviewCards", "DailyToDocumentAction"]

// Home から外した機能が読み込み時に使っていた API 関数。
const REMOVED_API_CALLS = [
  "fetchCalendar", // GET /api/v1/calendar（今日の予定）
  "fetchTasks", // GET /api/v1/tasks（今日の Task・ボード）
  "fetchDocuments", // GET /api/v1/documents?ship_on=today（今日出す Document）
  "fetchGoogleCalendarConnectionShared", // Google カレンダー接続
  "fetchGoogleCalendarEvents", // Google カレンダーの予定
  "fetchProjects", // GET /api/v1/projects（ボード）
  "fetchFocusState", // GET /api/v1/focus_sessions（ボード）
  "fetchJournalEntries", // GET /api/v1/journal_entries
  "fetchMemos", // GET /api/v1/memos
  "storeMemo", // メモ入力
  "createMemo",
]

describe("Home", () => {
  it("renders only 続きから (ResumeCards) and お知らせ (HomeNotices), resume first", () => {
    const source = read(PAGE)
    const jsx = source.slice(source.indexOf("return ("))
    const rendered = [...jsx.matchAll(/<([A-Z][A-Za-z]+)[\s/>]/g)].map((match) => match[1])
    // 「朝の受け取り」は画面フラグが ON のときだけ、続きからの上に出る。
    assert.deepEqual(rendered, ["BotInboxSection", "ResumeCards", "HomeNotices"])
    assert.match(jsx, /\{isBotInboxEnabled\(\) && <BotInboxSection \/>\}/)
    const components = imports(source)
      .filter(({ from }) => from.startsWith("@/components/"))
      .map(({ from }) => from)
      .sort()
    assert.deepEqual(components, ["@/components/dashboard/BotInboxSection", "@/components/dashboard/HomeNotices", "@/components/dashboard/ResumeCards"])
  })

  it("朝の受け取り calls only bot/inbox (and review on tap), and only behind the exact-true flag", () => {
    const section = read("components/dashboard/BotInboxSection.tsx")
    const paths = [...section.matchAll(/apiFetchForOwner<[^>]+>\(([^,]+),/g)].map((match) => match[1].trim()).sort()
    assert.deepEqual(paths, ["\"/api/v1/bot/inbox\"", "`/api/v1/bot/inbox?cursor=${encodeURIComponent(inbox.next_cursor)}`", "`/api/v1/bot/requests/${encodeURIComponent(item.id)}/review`"])
    assert.match(read("lib/launch-flags.ts"), /NEXT_PUBLIC_BOT_INBOX_ENABLED,\n\): boolean \{\n  return value === "true"/)
  })

  it("does not reach the removed Home components", () => {
    const { files } = reachableApiImports(PAGE)
    for (const name of REMOVED_COMPONENTS) {
      assert.equal(files.some((file) => file.endsWith(`/${name}.tsx`)), false, `${name} must not be reachable from Home`)
    }
  })

  it("loads only home/resume and dashboard?announcements_only=1, not the removed APIs", () => {
    const { api } = reachableApiImports(PAGE)
    const imported = new Set([...api.values()].flatMap((names) => [...names]))
    for (const name of REMOVED_API_CALLS) {
      assert.equal(imported.has(name), false, `${name} must not be imported on Home`)
    }
    const fetchers = [...imported].filter((name) => /^fetch[A-Z]/.test(name)).sort()
    assert.deepEqual(fetchers, ["fetchDashboardData", "fetchHomeResume"])
    assert.match(read(PAGE), /fetchDashboardData\(\{ announcementsOnly: true \}\)/)
    assert.doesNotMatch(read(PAGE), /lite:\s*true/)
    assert.match(read("lib/api/dashboard.ts"), /announcements_only/)
  })

  it("お知らせ shows only operator announcements, without the daily record", () => {
    const source = read("components/dashboard/HomeNotices.tsx")
    assert.doesNotMatch(source, /今日の記録|DailyToDocumentAction|daily-record|reminders/)
    assert.match(source, /運営からのお知らせ/)
  })
})
