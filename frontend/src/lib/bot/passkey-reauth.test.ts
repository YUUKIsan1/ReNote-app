import assert from "node:assert/strict"
import { after, test } from "node:test"
import { createRequire } from "node:module"
import { mkdtempSync, rmSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { fileURLToPath } from "node:url"

const frontend = fileURLToPath(new URL("../../../", import.meta.url))
const req = createRequire(join(frontend, "package.json"))
const { build, stop } = req("esbuild")
const dir = mkdtempSync(join(tmpdir(), "bot-reauth-"))
await build({
  absWorkingDir: frontend,
  outfile: join(dir, "fixture.cjs"),
  platform: "node",
  format: "cjs",
  bundle: true,
  logLevel: "silent",
  stdin: {
    contents: `export {reauthenticateForBotRegistration} from './src/lib/bot/passkey-reauth'; export {apiFetchForReauthenticatedBotOwner} from './src/lib/api/client';`,
    resolveDir: frontend,
    loader: "ts",
  },
  plugins: [
    {
      name: "primary-session",
      setup(b) {
        b.onResolve({ filter: /^@\/lib\/supabase\/(client|env)$/ }, (a) => ({
          path: a.path,
          namespace: "fixture",
        }))
        b.onLoad({ filter: /.*/, namespace: "fixture" }, (a) => ({
          contents: a.path.endsWith("/env")
            ? `export const requireSupabasePublicEnv=()=>({url:'https://auth.example.invalid',anonKey:'fixture-public-key'});`
            : `export const createSupabaseBrowserClient=()=>globalThis.__reauth.primary;`,
          loader: "js",
        }))
      },
    },
  ],
})
const { reauthenticateForBotRegistration, apiFetchForReauthenticatedBotOwner } =
  req(join(dir, "fixture.cjs"))
const originalFetch = globalThis.fetch
const originalWindow = globalThis.window
const originalWorkers = process.env.NEXT_PUBLIC_WORKERS_API_URL
process.env.NEXT_PUBLIC_WORKERS_API_URL = "https://worker.example.invalid"
Object.defineProperty(globalThis, "window", {
  configurable: true,
  value: { location: { hostname: "app.example.invalid" } },
})
after(() => {
  stop()
  rmSync(dir, { recursive: true, force: true })
  globalThis.fetch = originalFetch
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: originalWindow,
  })
  if (originalWorkers === undefined)
    delete process.env.NEXT_PUBLIC_WORKERS_API_URL
  else process.env.NEXT_PUBLIC_WORKERS_API_URL = originalWorkers
})
function fixture() {
  const calls: { url: string; init?: RequestInit }[] = []
  const f = {
    owner: "owner-a",
    primaryWrites: 0,
    wait: null as Promise<void> | null,
    badPassword: false,
    tokenOwner: "owner-a",
    calls,
    primary: {
      auth: {
        getUser: async () => ({
          data: { user: { id: f.owner, email: "qa@example.invalid" } },
          error: null,
        }),
        getSession: async () => ({
          data: {
            session: { user: { id: f.owner }, access_token: "primary-session" },
          },
        }),
        signInWithPassword: () => {
          f.primaryWrites++
          throw new Error("Primary sign-in forbidden")
        },
        signOut: () => {
          f.primaryWrites++
          throw new Error("Primary sign-out forbidden")
        },
      },
    },
  }
  globalThis.__reauth = f
  globalThis.fetch = async (input, init) => {
    const url = String(input)
    calls.push({ url, init })
    if (url.includes("/token")) {
      if (f.wait) await f.wait
      if (f.badPassword)
        return Response.json(
          {
            error: "invalid_grant",
            error_description: "private-provider-detail",
          },
          { status: 400 },
        )
      const user = {
        id: f.tokenOwner,
        aud: "authenticated",
        email: "qa@example.invalid",
        created_at: new Date().toISOString(),
      }
      const payload = Buffer.from(
        JSON.stringify({
          sub: user.id,
          exp: Math.floor(Date.now() / 1000) + 3600,
        }),
      ).toString("base64url")
      return Response.json({
        access_token: `eyJhbGciOiJIUzI1NiJ9.${payload}.fixture`,
        refresh_token: "fixture-refresh",
        expires_in: 3600,
        token_type: "bearer",
        user,
      })
    }
    if (url.includes("/logout")) return new Response(null, { status: 204 })
    return Response.json({ ok: true })
  }
  return f
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 30))
test("real Supabase SDK keeps password verification independent and sends fresh bearer only to registration", async () => {
  const f = fixture(),
    controller = new AbortController()
  const temporary = await reauthenticateForBotRegistration(
    f.owner,
    "fixture-password",
    controller.signal,
  )
  await temporary.post("authorize", { flowId: "flow" }, controller.signal)
  const app = f.calls.find((c) => c.url.includes("/api/"))!
  assert.equal(
    app.url,
    "https://worker.example.invalid/api/v1/bot/passkeys/registration/authorize",
  )
  assert.match(
    new Headers(app.init?.headers).get("authorization")!,
    /^Bearer ey/,
  )
  assert.equal(app.init?.cache, "no-store")
  assert.equal(app.init?.credentials, "omit")
  f.owner = "owner-b"
  await assert.rejects(
    temporary.post("finish", {}, controller.signal),
    /アカウントが変わりました/,
  )
  assert.equal(f.calls.filter((c) => c.url.includes("/api/")).length, 1)
  temporary.dispose()
  temporary.dispose()
  await settle()
  assert.equal(f.primaryWrites, 0)
  assert.equal(
    f.calls.filter((c) => c.url.includes("/logout?scope=local")).length,
    1,
  )
})
test("late SDK password response after cancellation is disposed without registration or primary session changes", async () => {
  const f = fixture(),
    controller = new AbortController()
  let release!: () => void
  f.wait = new Promise((resolve) => {
    release = resolve
  })
  const pending = reauthenticateForBotRegistration(
    f.owner,
    "fixture-password",
    controller.signal,
  )
  await settle()
  controller.abort()
  release()
  await assert.rejects(pending, /Password verification failed/)
  await settle()
  assert.equal(
    f.calls.some((c) => c.url.includes("/api/")),
    false,
  )
  assert.equal(f.primaryWrites, 0)
  assert.equal(
    f.calls.filter((c) => c.url.includes("/logout?scope=local")).length,
    1,
  )
})
test("narrow fresh-session API rejects other routes, queries, methods and wrong subjects before fetch", async () => {
  const f = fixture(),
    fresh = { user: { id: f.owner }, access_token: "fixture-fresh" }
  for (const [path, method] of [
    ["/api/v1/bot/connections", "POST"],
    ["/api/v1/bot/passkeys/registration/finish?x=1", "POST"],
    ["/api/v1/bot/passkeys/registration/authorize", "GET"],
  ]) {
    await assert.rejects(
      apiFetchForReauthenticatedBotOwner(path, f.owner, fresh, { method }),
      /Invalid Bot registration request/,
    )
  }
  await assert.rejects(
    apiFetchForReauthenticatedBotOwner(
      "/api/v1/bot/passkeys/registration/finish",
      f.owner,
      { ...fresh, user: { id: "owner-b" } },
      { method: "POST" },
    ),
    /アカウントが変わりました/,
  )
  assert.equal(f.calls.length, 0)
})
test("SDK password errors and unexpected accounts never expose provider detail or register a key", async () => {
  const f = fixture()
  f.badPassword = true
  await assert.rejects(
    reauthenticateForBotRegistration(
      f.owner,
      "fixture-password",
      new AbortController().signal,
    ),
    { message: "Password verification failed" },
  )
  f.badPassword = false
  f.tokenOwner = "owner-b"
  await assert.rejects(
    reauthenticateForBotRegistration(
      f.owner,
      "fixture-password",
      new AbortController().signal,
    ),
    { message: "Password verification failed" },
  )
  await settle()
  assert.equal(f.primaryWrites, 0)
  assert.equal(
    f.calls.some((c) => c.url.includes("/api/")),
    false,
  )
})
