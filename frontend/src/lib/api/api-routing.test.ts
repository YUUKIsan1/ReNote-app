import assert from "node:assert/strict"
import test from "node:test"
import { resolveApiBaseUrl, WORKERS_API_ROUTES } from "./api-routing.ts"
const config = { workersUrl: "https://workers.example.com/" }

test("every known method and path uses the configured Workers origin", () => {
  for (const route of WORKERS_API_ROUTES) {
    assert.equal(resolveApiBaseUrl(route.samplePath, { method: route.method }, config), "https://workers.example.com")
  }
})

test("unknown methods/paths and normalized paths fail without echoing private input", () => {
  for (const [path, method] of [
    ["/api/v1/notion/exports?token=private-marker", "GET"],
    ["/api/v1/integrations/notion/exports", "POST"],
    ["/api/v1/projects/not-a-number", "GET"],
    ["/api/v1/projects", "PUT"],
    ["/api/v1/tasks/1", "patch"],
    ["/api/v1/bot/connections", "POST"],
    ["/api/v1/bot/connections/fixture/revoke", "POST"],
    ["/api/v1/bot/passkeys/unknown/start", "POST"],
    ["https://other.example/api/v1/projects", "GET"],
    ["//other.example/api/v1/projects", "GET"],
    ["/api/v1/posts/..", "GET"],
    ["/api/v1/posts/%2e%2E", "GET"],
    ["/api/v1/posts/.%2e", "GET"],
    ["/api/v1/posts/a\\b", "GET"],
    ["/api/v1/projects#private-marker", "GET"],
  ]) {
    assert.throws(() => resolveApiBaseUrl(path, { method }, config), error => {
      assert.ok(error instanceof Error)
      assert.equal(error.message, "未対応のAPI操作です")
      assert.ok(!error.message.includes("private-marker"))
      return true
    })
  }
})

test("missing or unsafe Workers origins fail closed", () => {
  for (const workersUrl of [undefined, "", "javascript:alert(1)", "https://user:private-marker@workers.example.com", "https://workers.example.com/api", "https://workers.example.com/?token=private-marker", "https://workers.example.com/#marker"]) {
    assert.throws(() => resolveApiBaseUrl("/api/v1/projects", undefined, { workersUrl }), { message: "APIの接続先が設定されていません" })
  }
  assert.equal(resolveApiBaseUrl("/api/v1/projects", undefined, { workersUrl: "http://localhost:8787" }), "http://localhost:8787")
})

test("query and encoded segments keep their original routing boundary", () => {
  for (const [path, method] of [
    ["/api/v1/tasks/10/unlink_document?document_id=9", "DELETE"],
    ["/api/v1/calendar?start_at=x&end_at=y", "GET"],
    ["/api/v1/journal_entries?summary=dates", "GET"],
    ["/api/v1/search?q=sample&types=task", "GET"],
    ["/api/v1/journal_review?period=month&anchor=2024-02-01", "GET"],
    ["/api/v1/posts/" + encodeURIComponent("日本語/メモ"), "GET"],
    ["/api/v1/channels/" + encodeURIComponent("作業"), "GET"],
    ["/api/v1/profiles/" + encodeURIComponent("名前"), "GET"],
  ]) assert.equal(resolveApiBaseUrl(path, { method }, config), "https://workers.example.com")
})

test("all alternate actions and Bot PUT binding use explicit routes", () => {
  const uuid = "11111111-1111-4111-8111-111111111111"
  for (const action of ["following", "followers", "recommendations", "search", "relation"]) resolveApiBaseUrl(`/api/v1/follows/${action}`, undefined, config)
  for (const action of ["pause", "resume", "complete"]) resolveApiBaseUrl(`/api/v1/focus_sessions/42/${action}`, { method: "PATCH" }, config)
  for (const action of ["prepare", "passkey", "decision"]) resolveApiBaseUrl(`/api/v1/bot/consents/${uuid}/${action}`, { method: "POST" }, config)
  for (const action of ["start", "authorize", "finish"]) resolveApiBaseUrl(`/api/v1/bot/passkeys/registration/${action}`, { method: "POST" }, config)
  for (const action of ["start", "finish"]) resolveApiBaseUrl(`/api/v1/bot/passkeys/removal/${action}`, { method: "POST" }, config)
  assert.equal(resolveApiBaseUrl("/api/v1/bot/context-pack", { method: "POST" }, config), "https://workers.example.com")
  assert.throws(() => resolveApiBaseUrl("/api/v1/bot/context-pack", { method: "GET" }, config))
  assert.equal(resolveApiBaseUrl(`/api/v1/bot/requests?conversation_id=${uuid}`, { method: "GET" }, config), "https://workers.example.com")
  for (const action of ["cancel", "wake"]) resolveApiBaseUrl(`/api/v1/bot/requests/${uuid}/${action}`, { method: "POST" }, config)
  assert.equal(resolveApiBaseUrl("/api/v1/bot/requests/assignees", { method: "GET" }, config), "https://workers.example.com")
  assert.equal(resolveApiBaseUrl("/api/v1/bot/requests/assignees", { method: "PUT" }, config), "https://workers.example.com")
})
