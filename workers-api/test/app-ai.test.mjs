import assert from "node:assert/strict";
import test from "node:test";
import { SignJWT } from "jose";
import worker from "../src/index.ts";
import { parseTaskLine } from "../../shared/task-line.ts";
import { handleAppAI } from "../src/app-ai.ts";

const projects = [
  { id: "21", name: "ReNote" },
  { id: "22", name: "広報" },
];
const parse = (line, day = "2026-12-30") => parseTaskLine(line, projects, day);

test("one-line task uses calendar dates, weekdays, tags and explicit priority", () => {
  const input = parse("金曜までに LP 直す #ReNote !高");
  assert.deepEqual(input, { title: "LP 直す", projectId: "21", date: "2027-01-01", priority: "高", unresolved: [] });
  for (const [word, day] of [
    ["今日", "2026-12-30"],
    ["明日", "2026-12-31"],
    ["来週の月曜", "2027-01-04"],
    ["来週月曜日", "2027-01-04"],
    ["金曜日まで", "2027-01-01"],
    ["12/31", "2026-12-31"],
    ["1/2", "2027-01-02"],
  ]) {
    const item = parse(word + " 仕上げ ＃広報 ！中");
    assert.deepEqual([item.date, item.title, item.priority, item.projectId], [day, "仕上げ", "中", "22"]);
  }
  assert.equal(parse("金曜までに提出", "2027-01-01").date, "2027-01-01");
  assert.equal(parse("来週の月曜に送る", "2027-01-03").date, "2027-01-04");
  assert.equal(parse("見直し 2/29", "2028-02-28").date, "2028-02-29");
  assert.equal(parse("今日中に 登録 !低").title, "登録");
});

test("uncertain fields and unknown or duplicate projects do not disappear from the title", () => {
  for (const raw of ["2/30 確認", "明日 12/31 打合せ", "来週中に 準備", "急ぎで確認", "#不明 直す", "!低 !高 調整"]) {
    const result = parse(raw);
    assert.ok(result.unresolved.length > 0, raw);
    assert.equal(result.title, raw);
  }
  for (const raw of ["https://example.org/12/31#ReNote 参照", "C#で実装", "価格は1/20に相当"])
    assert.equal(parse(raw).title, raw);
  assert.equal(parseTaskLine("#ReNote 直す", [...projects, { id: "23", name: "ReNote" }], "2026-12-30").projectId, "");
});

test("app AI requires authenticated browser, origin, strict input and private responses", async () => {
  const origin = "https://app.example";
  const env = {
    SUPABASE_URL: "https://fixture.supabase.co",
    SUPABASE_JWT_SECRET: crypto.randomUUID() + crypto.randomUUID(),
    FRONTEND_URLS: origin,
    APP_AI_ENABLED: "true",
  };
  const token = await new SignJWT({ role: "authenticated" })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(crypto.randomUUID())
    .setIssuer(env.SUPABASE_URL + "/auth/v1")
    .setAudience("authenticated")
    .setExpirationTime("5m")
    .sign(new TextEncoder().encode(env.SUPABASE_JWT_SECRET));
  const request = (body = { action: "settings" }, headers = {}, query = "") =>
    new Request("https://api.example/api/v1/app_ai" + query, {
      method: "POST",
      headers: { origin, authorization: "Bearer " + token, "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    });
  assert.equal((await worker.fetch(request(), { ...env, APP_AI_ENABLED: undefined })).status, 404);
  assert.equal((await worker.fetch(request(undefined, { authorization: "" }), env)).status, 401);
  let calls = 0;
  for (const [req, status] of [
    [request({}, { origin: "https://elsewhere.example" }), 403],
    [request({ action: "settings", user_id: "2" }), 400],
    [
      request({
        action: "summary",
        kind: "document",
        id: "1",
        projectId: null,
        body: "plaintext",
        version: crypto.randomUUID(),
      }),
      400,
    ],
    [request({ action: "configure", enabled: "true" }), 400],
    [request({}, {}, "?q=text"), 400],
    [request({ line: "a".repeat(5000) }), 413],
  ]) {
    const response = await handleAppAI(req, env, async () => {
      calls++;
    });
    assert.equal(response.status, status);
    assert.equal(response.headers.get("cache-control"), "private, no-store");
  }
  const usageEnv = { ...env, APP_AI_ENABLED: undefined, AI_USAGE_ENABLED: "true" };
  assert.equal((await handleAppAI(request({ action: "usage" }), { ...env, APP_AI_ENABLED: undefined })).status, 404);
  for (const [req, status] of [
    [request({ action: "usage" }, { authorization: "" }), 401],
    [request({ action: "usage" }, { origin: "https://other.example" }), 403],
    [request({ action: "usage", user_id: "42" }), 400],
    [request({ action: "usage" }, {}, "?owner=1"), 400],
    [request({ action: "settings" }), 404],
  ]) {
    const result = await handleAppAI(req, usageEnv, async () => {
      calls++;
    });
    assert.equal(result.status, status);
    assert.equal(result.headers.get("cache-control"), "private, no-store");
  }
  assert.equal(calls, 0);
});

test("app AI accepts bounded JSON from a single text or chat response only", async () => {
  const { modelJSON } = await import("../src/app-ai.ts");
  for (const value of [
    { response: '{"picks":[0]}' },
    { choices: [{ message: { role: "assistant", content: '{"picks":[0]}' } }] },
  ]) {
    assert.deepEqual(modelJSON(value), { picks: [0] });
  }
  for (const value of [
    null,
    {},
    { choices: [] },
    { choices: [{ message: { content: "{}" } }, { message: { content: "{}" } }] },
    { response: " ".repeat(1025) + "{}" },
    { response: "a non-JSON response" },
  ])
    assert.equal(modelJSON(value), null);
});
