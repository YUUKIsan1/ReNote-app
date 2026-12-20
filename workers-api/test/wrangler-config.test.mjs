import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import test from "node:test"
import ts from "typescript"

const configText = await readFile(new URL("../wrangler.test.jsonc", import.meta.url), "utf8")
const parsed = ts.parseConfigFileTextToJson("wrangler.test.jsonc", configText)
assert.equal(parsed.error, undefined)
const config = parsed.config

test("every environment with cron triggers has a writer Hyperdrive binding", () => {
  const environments = [["default", config], ...Object.entries(config.env ?? {})]

  for (const [environment, settings] of environments) {
    const crons = settings.triggers?.crons ?? []
    if (crons.length === 0) continue

    const hyperdrive = settings.hyperdrive ?? []
    const writer = hyperdrive.find((item) => item.binding === "HYPERDRIVE_WRITER")
    const reader = hyperdrive.find((item) => item.binding === "HYPERDRIVE")
    assert.ok(writer, `${environment} enables cron without HYPERDRIVE_WRITER`)
    if (reader) {
      assert.notEqual(
        writer.id,
        reader.id,
        `${environment} reuses HYPERDRIVE as HYPERDRIVE_WRITER`,
      )
    }
  }
})

test("isolated staging binds its dedicated reader and writer before enabling Journal cron", () => {
  const staging = config.env?.staging
  assert.deepEqual(staging?.triggers?.crons, ["*/5 * * * *", "5 18 * * *"])
  assert.equal(
    staging?.hyperdrive?.find((item) => item.binding === "HYPERDRIVE")?.id,
    "33333333333333333333333333333333",
  )
  assert.equal(
    staging?.hyperdrive?.find((item) => item.binding === "HYPERDRIVE_WRITER")?.id,
    "44444444444444444444444444444444",
  )
  assert.notEqual(
    staging?.hyperdrive?.find((item) => item.binding === "HYPERDRIVE")?.id,
    staging?.hyperdrive?.find((item) => item.binding === "HYPERDRIVE_WRITER")?.id,
  )
})

test("environment CORS allows only its verified frontend origins", () => {
  const expected = [
    "https://staging.example.invalid",
  ]
  assert.equal(config.env?.staging?.vars?.FRONTEND_URLS, expected.join(","))
  assert.equal(config.vars?.FRONTEND_URLS, "http://localhost:3000")
  assert.equal(
    config.env?.production?.vars?.FRONTEND_URLS,
    "https://production.example.invalid",
  )

  for (const origin of expected) {
    assert.equal(new URL(origin).origin, origin)
    assert.equal(origin.startsWith("https://"), true)
    assert.equal(origin.includes("*"), false)
  }
})

test("Bot OAuth profiles keep logs but disable invocation logs", () => {
  assert.equal(config.observability, undefined)
  const expected = {
    enabled: true,
    head_sampling_rate: 1,
    redact_query_string: true,
    logs: {
      enabled: true,
      head_sampling_rate: 1,
      invocation_logs: true,
      persist: true,
    },
  }
  const botProfile = { ...expected, logs: { ...expected.logs, invocation_logs: false } }
  assert.deepEqual(config.env?.staging?.observability, botProfile)
  // 本番も entrypoint.ts（OAuth 入口）を使うので、STG と同じく invocation logs を止める。
  assert.deepEqual(config.env?.production?.observability, botProfile)

  for (const [environment, settings] of [["default", config], ...Object.entries(config.env ?? {})]) {
    if (["staging", "production"].includes(environment)) continue
    assert.equal(settings.observability, undefined, `${environment} enables Gate 0 observability`)
  }
})

test("production uses dedicated bindings and enables only the audited five-minute and overnight crons", () => {
  const production = config.env?.production
  const stagingIds = new Set(config.env?.staging?.hyperdrive?.map((item) => item.id))
  const reader = production?.hyperdrive?.find((item) => item.binding === "HYPERDRIVE")?.id
  const writer = production?.hyperdrive?.find((item) => item.binding === "HYPERDRIVE_WRITER")?.id

  assert.equal(production?.name, "app-fixture-production")
  assert.equal(production?.workers_dev, false)
  assert.equal(production?.preview_urls, false)
  assert.deepEqual(production?.triggers?.crons, ["*/5 * * * *", "5 18 * * *"])
  assert.equal(production?.vars?.FRONTEND_URLS?.includes(","), false)
  assert.equal(production?.vars?.SUPABASE_URL, "https://auth-production.example.invalid")
  assert.equal(config.env?.staging?.vars?.SUPABASE_URL, "https://auth-staging.example.invalid")
  assert.notEqual(production?.vars?.SUPABASE_URL, config.env?.staging?.vars?.SUPABASE_URL)
  assert.notEqual(reader, writer)
  assert.equal(stagingIds.has(reader), false)
  assert.equal(stagingIds.has(writer), false)
})
