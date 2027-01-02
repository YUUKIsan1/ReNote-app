import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import { resolveConfiguredApiBaseUrl, readApiRoutingConfig } from "./api-routing.ts"

import { googleCalendarConnectionRequest, googleCalendarOAuthStartRequest,
  googleCalendarOAuthCallbackRequest, googleCalendarDisconnectRequest, googleCalendarEventsRequest } from "../google-calendar/contracts.ts"

const RAILS = "https://rails.example.com"
const WORKERS = "https://workers.example.com"

const USER_PATHS = [
  { screen: "Notifications", path: "/api/v1/notifications", expect: WORKERS },
  { screen: "Memos list", path: "/api/v1/memos?scope=quick&limit=50", expect: WORKERS },
  { screen: "Memo search", path: "/api/v1/memos/search", init: { method: "POST" }, expect: WORKERS },
  { screen: "Memo detail", path: "/api/v1/memos/9", expect: WORKERS },
  { screen: "Memo comments", path: "/api/v1/memos/9/comments", expect: WORKERS },
  { screen: "Calendar", path: "/api/v1/calendar?start_at=2026-09-21T00%3A00%3A00Z&end_at=2026-09-28T00%3A00%3A00Z", expect: WORKERS },
  { screen: "Channels list", path: "/api/v1/channels", expect: WORKERS },
  { screen: "Channel detail", path: "/api/v1/channels/focus", expect: WORKERS },
  { screen: "Journal reminder", path: "/api/v1/journal_reminder_preference", expect: WORKERS },
  { screen: "Journal entries", path: "/api/v1/journal_entries?date=2026-09-21", expect: WORKERS },
  { screen: "Home", path: "/api/v1/dashboard?announcements_only=1", expect: WORKERS },
  { screen: "Home lite", path: "/api/v1/dashboard?lite=1", expect: WORKERS },
  { screen: "Projects list", path: "/api/v1/projects", expect: WORKERS },
  { screen: "Project detail", path: "/api/v1/projects/42", expect: WORKERS },
  { screen: "Project tasks", path: "/api/v1/projects/42/tasks?view=story", expect: WORKERS },
  { screen: "Project inbox", path: "/api/v1/projects/42/inbox", expect: WORKERS },
  { screen: "Project invite show", path: "/api/v1/projects/42/invite", expect: WORKERS },
  { screen: "Project invite preview", path: "/api/v1/project-invites/publicToken", expect: WORKERS },
  { screen: "Global inbox", path: "/api/v1/inbox", expect: WORKERS },
  { screen: "Task detail", path: "/api/v1/tasks/10", expect: WORKERS },
  { screen: "Tasks list", path: "/api/v1/tasks?today=true", expect: WORKERS },
  { screen: "Documents list", path: "/api/v1/documents", expect: WORKERS },
  { screen: "Document detail", path: "/api/v1/documents/9", expect: WORKERS },
  { screen: "Document markdown", path: "/api/v1/documents/9/markdown", expect: WORKERS },
  { screen: "Header Me lite", path: "/api/v1/me?lite=1", expect: WORKERS },
  { screen: "Me profile", path: "/api/v1/me?profile=1", expect: WORKERS },
  { screen: "Notion connection", path: "/api/v1/integrations/notion/connection", expect: WORKERS },
  { screen: "Google Calendar connection", path: "/api/v1/integrations/google_calendar/connection", expect: WORKERS },
  { screen: "Following Posts", path: "/api/v1/posts?scope=following", expect: WORKERS },
  { screen: "People search", path: "/api/v1/people/search?q=peer", expect: WORKERS },
  { screen: "Full Me", path: "/api/v1/me?range=7d", expect: WORKERS },
  { screen: "Project write", path: "/api/v1/projects", init: { method: "POST" }, expect: WORKERS },
] as const

test("legacy env flags cannot route any user path back to Rails", t => {
  const names = ["NEXT_PUBLIC_API_URL", "NEXT_PUBLIC_WORKERS_API_URL", "NEXT_PUBLIC_WORKERS_READS_ENABLED",
    "NEXT_PUBLIC_WORKERS_WRITES_ENABLED", "NEXT_PUBLIC_WORKERS_GOOGLE_CALENDAR_ENABLED", "NEXT_PUBLIC_WORKERS_NOTION_ENABLED"]
  const original = names.map(name => process.env[name])
  t.after(() => names.forEach((name, i) => { if (original[i] === undefined) delete process.env[name]; else process.env[name] = original[i] }))
  process.env.NEXT_PUBLIC_WORKERS_API_URL = WORKERS
  process.env.NEXT_PUBLIC_API_URL = RAILS
  for (const value of [undefined, "false", "true", "TRUE"]) {
    for (const name of names.slice(2)) { if (value === undefined) delete process.env[name]; else process.env[name] = value }
    assert.deepEqual(readApiRoutingConfig(), { workersUrl: WORKERS })
    for (const row of USER_PATHS) {
      assert.equal(resolveConfiguredApiBaseUrl(row.path, "init" in row ? row.init : undefined), WORKERS, row.screen)
    }
  }
  for (const request of [googleCalendarConnectionRequest(), googleCalendarOAuthStartRequest(),
    googleCalendarOAuthCallbackRequest("fixture-code", "fixture-state"), googleCalendarDisconnectRequest(),
    googleCalendarEventsRequest("2026-01-01T00:00:00Z", "2026-02-01T00:00:00Z")]) {
    assert.equal(resolveConfiguredApiBaseUrl(request.path, request.init), WORKERS)
  }
  delete process.env.NEXT_PUBLIC_WORKERS_API_URL
  assert.throws(() => resolveConfiguredApiBaseUrl("/api/v1/projects"), { message: "APIの接続先が設定されていません" })
})

test("browser and server helpers share the env-backed resolver", () => {
  const client = readFileSync(new URL("./client.ts", import.meta.url), "utf8")
  const server = readFileSync(new URL("./server.ts", import.meta.url), "utf8")
  assert.match(client, /resolveConfiguredApiBaseUrl\(path, init\)/)
  assert.match(server, /resolveConfiguredApiBaseUrl\(path, init\)/)
})

test("user-path helpers still issue the contracted routes", () => {
  const projects = readFileSync(new URL("./projects.ts", import.meta.url), "utf8")
  const dashboard = readFileSync(new URL("./dashboard.ts", import.meta.url), "utf8")
  const documents = readFileSync(new URL("./documents.ts", import.meta.url), "utf8")
  const me = readFileSync(new URL("./me.ts", import.meta.url), "utf8")
  const memos = readFileSync(new URL("./memos.ts", import.meta.url), "utf8")
  const memoComments = readFileSync(new URL("./memo-comments.ts", import.meta.url), "utf8")
  const calendar = readFileSync(new URL("./calendar.ts", import.meta.url), "utf8")
  const channels = readFileSync(new URL("./channels.ts", import.meta.url), "utf8")
  const journalEntries = readFileSync(new URL("./journal-entries.ts", import.meta.url), "utf8")
  const journalReminder = readFileSync(new URL("./journal-reminder-preferences.ts", import.meta.url), "utf8")
  const notifications = readFileSync(new URL("./notifications.ts", import.meta.url), "utf8")
  const workInbox = readFileSync(new URL("./work-inbox.ts", import.meta.url), "utf8")
  const tasks = readFileSync(new URL("./tasks.ts", import.meta.url), "utf8")
  const serverProjects = readFileSync(new URL("./projects.server.ts", import.meta.url), "utf8")
  const serverTasks = readFileSync(new URL("./tasks.server.ts", import.meta.url), "utf8")

  assert.match(projects, /`\/api\/v1\/projects\$\{query\}`/)
  assert.match(projects, /apiFetchForOwner<\{ projects: ProjectListItem\[\] \}>\(path, owner/)
  assert.match(projects, /`\/api\/v1\/projects\/\$\{encodeURIComponent\(id\)\}`/)
  assert.match(projects, /`\/api\/v1\/projects\/\$\{id\}\/inbox`/)
  assert.match(projects, /`\/api\/v1\/projects\/\$\{encodeURIComponent\(id\)\}\/tasks\$\{projectTaskQuery/)
  assert.match(projects, /`\/api\/v1\/projects\/\$\{id\}\/invite`/)
  assert.match(projects, /`\/api\/v1\/project-invites\/\$\{encodeURIComponent\(token\)\}`/)
  assert.match(projects, /`\/api\/v1\/project-invites\/\$\{encodeURIComponent\(token\)\}\/join`/)
  assert.match(projects, /resolveConfiguredApiBaseUrl\(path\)/)
  assert.match(dashboard, /`\/api\/v1\/dashboard\$\{query\}`/)
  assert.match(documents, /`\/api\/v1\/documents\$\{documentQuery/)
  assert.match(documents, /`\/api\/v1\/documents\/\$\{id\}`/)
  assert.match(documents, /`\/api\/v1\/documents\/\$\{encodeURIComponent\(id\)\}\/markdown`/)
  assert.match(me, /"\/api\/v1\/me\?lite=1"/)
  assert.match(me, /"\/api\/v1\/me\?profile=1"/)
  assert.match(memos, /`\/api\/v1\/memos\?\$\{params\}/)
  assert.match(memos, /"\/api\/v1\/memos\/search"[\s\S]*method: "POST"/)
  assert.doesNotMatch(memos, /params\.set\("q"/)
  assert.match(memos, /`\/api\/v1\/memos\/\$\{id\}`/)
  assert.match(memoComments, /`\/api\/v1\/memos\/\$\{memoId\}\/comments`/)
  assert.match(calendar, /`\/api\/v1\/calendar\?\$\{query/)
  assert.match(channels, /`\/api\/v1\/channels\?\$\{search/)
  assert.match(journalEntries, /`\/api\/v1\/journal_entries\?\$\{query\}`/)
  assert.match(journalReminder, /"\/api\/v1\/journal_reminder_preference"/)
  assert.match(notifications, /"\/api\/v1\/notifications"/)
  assert.match(workInbox, /"\/api\/v1\/inbox"/)
  assert.match(tasks, /`\/api\/v1\/tasks\/\$\{id\}`/)
  assert.match(serverTasks, /`\/api\/v1\/tasks\/\$\{id\}`/)
  assert.match(serverProjects, /serverApiFetch<\{ projects: Project\[\] \}>\("\/api\/v1\/projects"/)
  assert.match(serverProjects, /`\/api\/v1\/projects\/\$\{id\}`/)
  assert.match(serverProjects, /`\/api\/v1\/projects\/\$\{id\}\/tasks\$\{projectTaskQuery/)
})
