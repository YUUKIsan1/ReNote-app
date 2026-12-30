import assert from "node:assert/strict"
import { after, test } from "node:test"
import { createRequire } from "node:module"
import { mkdtempSync, rmSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { fileURLToPath } from "node:url"
import type { BotConnection } from "./contracts"
const frontend = fileURLToPath(new URL("../../../", import.meta.url)),
  req = createRequire(join(frontend, "package.json"))
const { build, stop } = req("esbuild"),
  { Window } = req("happy-dom"),
  dir = mkdtempSync(join(tmpdir(), "renote-bot-passkey-ui-"))
const mocks = {
  "next/link": `import React from 'react';export default function Link({children,prefetch,...p}){return React.createElement('a',p,children)}`,
  "@/lib/api/client": `export class ApiException extends Error{constructor(status,error){super(error?.message??'');this.status=status;this.error=error}};globalThis.__ApiException=ApiException;export const apiFetch=(...args)=>globalThis.__passkeyUI.api(...args);export const apiFetchForOwner=(...args)=>globalThis.__passkeyUI.api(...args);export const readFreshBrowserSessionUserId=async()=>globalThis.__passkeyUI.owner;`,
  "@/lib/supabase/client": `export const createSupabaseBrowserClient=()=>({auth:{getUser:async()=>({data:{user:{id:globalThis.__passkeyUI.owner,email:'qa@example.invalid'}},error:null}),onAuthStateChange:()=>({data:{subscription:{unsubscribe(){}}}})}})`,
  "@/lib/auth/sign-out-client": `export const signOutAndRedirect=async(to,options)=>{globalThis.__passkeyUI.signOut.push({to,options})};`,
  "@/lib/bot/passkeys": `export class PasskeyCancelledError extends Error{};export const passkeysSupported=()=>globalThis.__passkeyUI.supported;export const getPasskey=(o,s)=>globalThis.__passkeyUI.native('get',o,s);export const createPasskey=(o,s)=>globalThis.__passkeyUI.native('create',o,s);`,
  "@/lib/bot/passkey-reauth": `export const reauthenticateForBotRegistration=(...args)=>globalThis.__passkeyUI.reauthenticate(...args);`,
  "@/lib/bot/passkey-totp": `export const prepareBotTotp=(...args)=>globalThis.__passkeyUI.totpPrepare(...args);export const verifyBotTotp=(...args)=>globalThis.__passkeyUI.totpVerify(...args);`,
  "@/components/common/ConfirmDialogProvider": `export const useConfirmDialog=()=>async(options)=>globalThis.__passkeyUI.confirm(options);`,
}
await build({
  absWorkingDir: frontend,
  outfile: join(dir, "fixture.cjs"),
  platform: "node",
  format: "cjs",
  bundle: true,
  logLevel: "silent",
  stdin: {
    contents: `export{act,createElement}from'react';export{createRoot}from'react-dom/client';export{ConsentForm}from'./src/components/bot/BotConsentClient';export{BotPasskeysPanel}from'./src/components/bot/BotPasskeysPanel';export{BotConnectionsPanel}from'./src/components/bot/BotConnectionsPanel';`,
    resolveDir: frontend,
    loader: "tsx",
  },
  plugins: [
    {
      name: "fake-boundaries",
      setup(b) {
        b.onResolve({ filter: /^(?:react|react-dom)(?:\/.*)?$/ }, (a) => ({
          path: req.resolve(a.path),
          external: true,
        }))
        b.onResolve(
          {
            filter:
              /^(next\/link|@\/lib\/(api\/client|supabase\/client|auth\/sign-out-client|bot\/passkeys|bot\/passkey-reauth|bot\/passkey-totp)|@\/components\/common\/ConfirmDialogProvider)$/,
          },
          (a) => ({ path: a.path, namespace: "fixture" }),
        )
        b.onLoad({ filter: /.*/, namespace: "fixture" }, (a) => ({
          contents: mocks[a.path as keyof typeof mocks],
          loader: "js",
          resolveDir: frontend,
        }))
      },
    },
  ],
})
const win = new Window({ url: "https://app.example/settings/bots" })
for (const name of [
  "window",
  "document",
  "navigator",
  "HTMLElement",
  "Event",
  "MouseEvent",
  "FormData",
])
  Object.defineProperty(globalThis, name, {
    configurable: true,
    value: name === "window" ? win : win[name],
  })
globalThis.IS_REACT_ACT_ENVIRONMENT = true
const {
  act,
  createElement,
  createRoot,
  ConsentForm,
  BotPasskeysPanel,
  BotConnectionsPanel,
} = createRequire(import.meta.url)(join(dir, "fixture.cjs"))
after(() => {
  stop()
  win.happyDOM.close()
  rmSync(dir, { recursive: true, force: true })
})
const request = "11111111-1111-4111-8111-111111111111"
const originalWorkersUrl = process.env.NEXT_PUBLIC_WORKERS_API_URL
after(() => {
  if (originalWorkersUrl === undefined) delete process.env.NEXT_PUBLIC_WORKERS_API_URL
  else process.env.NEXT_PUBLIC_WORKERS_API_URL = originalWorkersUrl
})
async function fixture(
  component = "keys",
  {
    registered = false, supported = true, loadError = false,
    clientName = null as string | null, redirectHost = null as string | null,
    requestedScopes = ["tasks:read", "resume:read"],
    availableScopes = ["tasks:read", "resume:read"] as string[] | null | string,
    connectionRows = undefined as BotConnection[] | undefined,
    connectionsTruncated = false,
    totpMode = "enroll" as "enroll" | "verify",
    passwordFallback = false,
    startError = null as string | null,
    authorizeError = null as string | null,
    staleLogin = false,
    workersUrl = "https://worker.example.invalid",
  } = {},
) {
  const calls: {
      path: string
      owner: string
      body: Record<string, unknown> | undefined
    }[] = [],
    native: string[] = [],
    reauth: string[] = [],
    totp: string[] = [],
    copied: string[] = [],
    disposed: string[] = [],
    signOut: { to: string; options: unknown }[] = []
  const confirmations: { title: string; description: string }[] = []
  const keys = {
    bootstrapped: registered,
    keys: registered
      ? [{ id: "key-1", created_at: "2026-10-21T00:00:00Z" }]
      : [],
    can_add: true,
    recovery_available: false,
  }
  const f = {
    clipboardFails: false,
    clipboardWait: null as Promise<void> | null,
    owner: "owner-a",
    signOut,
    supported,
    keys,
    wait: null as Promise<void> | null,
    cancel: false,
    confirmResult: true,
    confirm: async (options: { title: string; description: string }) => {
      confirmations.push(options)
      return f.confirmResult
    },
    native: async (kind: string, _options: unknown, signal: AbortSignal) => {
      native.push(kind)
      if (f.wait) await f.wait
      signal.throwIfAborted()
      if (f.cancel) throw new DOMException("Cancelled", "NotAllowedError")
      return { native: kind }
    },
    api: async (path: string, owner: string, init?: RequestInit) => {
      const body = init?.body ? JSON.parse(String(init.body)) : undefined
      calls.push({ path, owner, body })
      if (init?.signal?.aborted) throw new Error("Aborted")
      if (path === "/api/v1/bot/passkeys") {
        if (loadError) throw new Error("Offline")
        return structuredClone(keys)
      }
      if (path.endsWith("/connections"))
        return {
          connections: connectionRows ?? [
            {
              id: request,
              client_id: "Connected Bot",
              client_name: clientName, redirect_host: redirectHost,
              scopes: ["tasks:read"],
              authorized_at: "2026-10-21T00:00:00Z",
              expires_at: "2027-01-01T00:00:00Z",
              status: "active",
            },
          ],
          truncated: connectionsTruncated,
        }
      if (path.endsWith("/revoke"))
        return { revoked: true, provider_cleanup_pending: false }
      if (path.endsWith("/prepare"))
        return {
          clientName: "QA Bot",
          clientId: "qa-client",
          redirectHost: "client.example",
          redirectUri: "https://client.example/callback",
          scope: requestedScopes,
          ...(availableScopes === null ? {} : { availableScopes }),
          nonce: "nonce",
          expiresAt: Date.now() + 300000,
        }
      if (path.endsWith("/decision"))
        return { redirectTo: "https://client.example/callback" }
      const apiError = (code: string) =>
        new (globalThis as unknown as {
          __ApiException: new (status: number, error: object) => Error
        }).__ApiException(400, { code, message: code })
      if (path.endsWith("/registration/start") && startError)
        throw apiError(startError)
      if (path.endsWith("/registration/authorize") && authorizeError)
        throw apiError(authorizeError)
      if (path.endsWith("/registration/start"))
        return {
          flowId: "flow",
          authorization: keys.bootstrapped ? "passkey" : "totp",
          ...(keys.bootstrapped
            ? {}
            : {
                password_fallback: passwordFallback,
                recent_login_required: staleLogin,
              }),
          options: { challenge: "challenge" },
          expiresAt: Date.now() + 300000,
        }
      if (path.endsWith("/registration/authorize"))
        return {
          options: { challenge: "new-key" },
          expiresAt: Date.now() + 120000,
        }
      if (path.endsWith("/registration/finish")) {
        keys.bootstrapped = true
        keys.keys.push({ id: "key-2", created_at: "2026-10-21T01:00:00Z" })
        return { registered: true }
      }
      if (path.endsWith("/removal/start"))
        return {
          flowId: "flow",
          authorization: "passkey",
          options: { challenge: "remove" },
          expiresAt: Date.now() + 120000,
        }
      if (path.endsWith("/removal/finish")) {
        keys.keys = []
        keys.can_add = false
        return { removed: true }
      }
      if (path.endsWith("/passkey"))
        return { options: { challenge: "consent" } }
      throw new Error("Unexpected API")
    },
    totpPrepare: async (owner: string) => {
      assert.equal(owner, f.owner)
      return totpMode === "enroll"
        ? {
            mode: "enroll",
            factorId: "factor-1",
            qrCode: "data:image/svg+xml;utf-8,<svg></svg>",
            secret: "FIXTURESETUPKEY",
          }
        : { mode: "verify", factorId: "factor-1" }
    },
    totpVerify: async (owner: string, factorId: string, code: string) => {
      assert.equal(owner, f.owner)
      totp.push(`${factorId}:${code}`)
      return {
        post: async (operation: string, body: unknown, signal: AbortSignal) =>
          f.api(`/api/v1/bot/passkeys/registration/${operation}`, f.owner, {
            body: JSON.stringify(body),
            signal,
          }),
        dispose: () => disposed.push("totp"),
      }
    },
    reauthenticate: async (_owner: string, password: string) => {
      reauth.push(password)
      return {
        post: async (operation: string, body: unknown, signal: AbortSignal) =>
          f.api(`/api/v1/bot/passkeys/registration/${operation}`, f.owner, {
            body: JSON.stringify(body),
            signal,
          }),
        dispose: () => disposed.push("temporary-only"),
      }
    },
  }
  globalThis.__passkeyUI = f
  process.env.NEXT_PUBLIC_WORKERS_API_URL = workersUrl
  Object.defineProperty(win.navigator, "clipboard", {
    configurable: true,
    value: { writeText: async (text: string) => {
      if (f.clipboardWait) await f.clipboardWait
      if (f.clipboardFails) throw new Error("fixture-clipboard-private-error")
      copied.push(text)
    } },
  })
  const container = document.createElement("div")
  document.body.append(container)
  const root = createRoot(container)
  await act(async () =>
    root.render(
      createElement(
        component === "consent"
          ? ConsentForm
          : component === "connections"
            ? BotConnectionsPanel
            : BotPasskeysPanel,
        component === "consent"
          ? { owner: f.owner, requestId: request }
          : { owner: f.owner },
      ),
    ),
  )
  const button = (label: string) =>
    [...container.querySelectorAll("button")].find(
      (b) => b.textContent === label,
    )
  const click = async (label: string) => {
    const b = button(label)
    assert.ok(b, `Missing button ${label}`)
    await act(async () => b.click())
  }
  return {
    f,
    container,
    calls,
    native,
    reauth,
    totp,
    copied,
    disposed,
    signOut,
    confirmations,
    button,
    click,
    close: async () => {
      await act(async () => root.unmount())
      container.remove()
    },
  }
}
test("consent requires a native assertion, freezes scopes and cancellation never approves", async () => {
  const f = await fixture("consent", { registered: true })
  try {
    assert.equal(f.calls.filter((c) => c.path.endsWith("/decision")).length, 0)
    f.f.cancel = true
    await f.click("パスキーで確認して接続")
    assert.equal(f.calls.filter((c) => c.path.endsWith("/decision")).length, 0)
    assert.equal(f.button("パスキーで確認して接続")?.disabled, false)
    f.f.cancel = false
    await f.click("パスキーで確認して接続")
    const approval = f.calls.find((c) => c.path.endsWith("/decision"))
    assert.deepEqual(approval?.body?.response, { native: "get" })
    assert.deepEqual(approval?.body?.scopes, ["tasks:read", "resume:read"])
  } finally {
    await f.close()
  }
})

const consentScopes = ["tasks:read", "resume:read", "documents:draft:create", "tasks:status:update"]
function checkbox(f: Awaited<ReturnType<typeof fixture>>, scope: string) {
  const input = f.container.querySelector<HTMLInputElement>(`input[value="${scope}"]`)
  assert.ok(input, `Missing checkbox ${scope}`)
  return input
}
test("write consent offers only server-available requested scopes and never preselects writes", async () => {
  const f = await fixture("consent", { registered: true, requestedScopes: consentScopes, availableScopes: consentScopes })
  try {
    for (const scope of consentScopes) {
      assert.equal(checkbox(f, scope).disabled, false)
      assert.equal(checkbox(f, scope).checked, scope.endsWith(":read"))
    }
    assert.equal(f.native.length, 0)
    assert.equal(f.calls.some(c => c.path.endsWith("/decision")), false)
    assert.match(f.container.textContent!, /365日/)
    assert.match(f.container.textContent!, /退会/)
    assert.match(f.container.textContent!, /バックアップ/)
    const privacy = f.container.querySelector<HTMLAnchorElement>('a[href="/privacy"]')
    assert.ok(privacy)
    assert.equal(privacy.target, "_blank")
    await act(async () => checkbox(f, "documents:draft:create").click())
    await f.click("パスキーで確認して接続")
    const selected = ["tasks:read", "resume:read", "documents:draft:create"]
    assert.deepEqual(f.calls.find(c => c.path.endsWith("/passkey"))?.body?.scopes, selected)
    const approved = f.calls.find(c => c.path.endsWith("/decision"))!
    assert.deepEqual(approved.body?.scopes, selected)
    assert.equal(approved.body?.lifetime_days, 90)
    assert.deepEqual(Object.keys(approved.body!).sort(), ["decision", "lifetime_days", "nonce", "response", "scopes"])
  } finally { await f.close() }
})

test("a new connection can choose 1, 7, 30, or 90 days and defaults to 90", async () => {
  const f = await fixture("consent", { registered: true, requestedScopes: ["tasks:read"], availableScopes: ["tasks:read"] })
  try {
    const radios = [...f.container.querySelectorAll<HTMLInputElement>('input[name="connection-lifetime"]')]
    assert.deepEqual(radios.map(radio => radio.value), ["1", "7", "30", "90"])
    assert.equal(radios.find(radio => radio.checked)?.value, "90")
    const week = radios.find(radio => radio.value === "7")
    assert.ok(week)
    await act(async () => week.click())
    await f.click("パスキーで確認して接続")
    assert.equal(f.calls.find(c => c.path.endsWith("/decision"))?.body?.lifetime_days, 7)
  } finally { await f.close() }
})

test("write-only consent requires explicit selection and cancellation cannot submit approval", async () => {
  const scope = "tasks:status:update"
  const f = await fixture("consent", { registered: true, requestedScopes: [scope], availableScopes: [scope] })
  let release!: () => void
  try {
    assert.equal(checkbox(f, scope).checked, false)
    assert.equal(checkbox(f, scope).disabled, false)
    assert.equal(f.button("パスキーで確認して接続")?.disabled, true)
    await f.click("パスキーで確認して接続")
    assert.equal(f.native.length, 0)
    await act(async () => checkbox(f, scope).click())
    f.f.wait = new Promise(resolve => { release = resolve })
    f.f.cancel = true
    await f.click("パスキーで確認して接続")
    assert.equal(checkbox(f, scope).disabled, true)
    await act(async () => release())
    assert.equal(f.calls.some(c => c.path.endsWith("/decision")), false)
    assert.equal(checkbox(f, scope).disabled, false)
    assert.equal(checkbox(f, scope).checked, true)
    f.f.wait = null
    f.f.cancel = false
    await f.click("パスキーで確認して接続")
    assert.deepEqual(f.calls.find(c => c.path.endsWith("/decision"))?.body?.scopes, [scope])
  } finally { await f.close() }
})

test("stopped read and write scopes stay unchecked and cannot enter the selected subset", async () => {
  const f = await fixture("consent", { registered: true, requestedScopes: consentScopes, availableScopes: ["tasks:read"] })
  try {
    for (const scope of consentScopes) {
      assert.equal(checkbox(f, scope).disabled, scope !== "tasks:read")
      assert.equal(checkbox(f, scope).checked, scope === "tasks:read")
    }
    assert.doesNotMatch(f.container.textContent!, /365日/)
    await f.click("パスキーで確認して接続")
    assert.deepEqual(f.calls.find(c => c.path.endsWith("/decision"))?.body?.scopes, ["tasks:read"])
  } finally { await f.close() }
})

test("missing, malformed, empty or unrelated permissions disable approval but preserve keyless denial", async () => {
  for (const availableScopes of [null, "tasks:read", [], ["documents:draft:create"]]) {
    const f = await fixture("consent", { registered: true, availableScopes })
    try {
      for (const scope of ["tasks:read", "resume:read"]) {
        assert.equal(checkbox(f, scope).disabled, true)
        assert.equal(checkbox(f, scope).checked, false)
      }
      assert.equal(f.button("パスキーで確認して接続")?.disabled, true)
      await f.click("パスキーで確認して接続")
      assert.equal(f.native.length, 0)
      await f.click("許可しない")
      const decision = f.calls.find(c => c.path.endsWith("/decision"))!
      assert.equal(decision.body?.decision, "deny")
      assert.deepEqual(decision.body?.scopes, [])
      assert.equal(decision.body?.response, undefined)
      assert.equal(decision.body?.lifetime_days, undefined)
      assert.deepEqual(Object.keys(decision.body ?? {}).sort(), ["decision", "nonce", "scopes"])
    } finally { await f.close() }
  }
})
async function submitForm(f: { container: HTMLElement }) {
  await act(async () =>
    f.container
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
  )
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 1150))
  })
}
test("initial registration enrolls TOTP (QR, setup key, copy, 6-digit code) then an explicit new-key click, and never connects a Bot", async () => {
  const f = await fixture()
  try {
    await f.click("パスキーを登録")
    assert.equal(f.native.length, 0)
    assert.match(f.container.textContent!, /認証アプリで登録を確認/)
    const qr = f.container.querySelector("img") as HTMLImageElement
    assert.equal(qr.getAttribute("alt"), "認証アプリ登録用のQRコード")
    assert.match(qr.getAttribute("src")!, /^data:image\/svg\+xml/)
    assert.equal(
      f.container.querySelector("[data-testid=totp-setup-key]")?.textContent,
      "FIXTURESETUPKEY",
    )
    await f.click("キーをコピー")
    assert.deepEqual(f.copied, ["FIXTURESETUPKEY"])
    assert.ok(f.button("コピーしました"))
    assert.equal(f.container.querySelector("input[name=password]"), null)
    assert.equal(f.button("パスワードで確認する"), undefined)
    const input = f.container.querySelector(
      "input[name=totp]",
    ) as HTMLInputElement
    assert.equal(input.getAttribute("inputmode"), "numeric")
    assert.equal(input.getAttribute("autocomplete"), "one-time-code")
    input.value = "123456"
    await submitForm(f)
    assert.equal(input.value, "")
    assert.deepEqual(f.totp, ["factor-1:123456"])
    assert.equal(f.reauth.length, 0)
    assert.equal(f.native.length, 0)
    await f.click("新しいパスキーを登録")
    assert.deepEqual(f.native, ["create"])
    assert.equal(f.disposed.length, 1)
    assert.equal(
      f.calls.some((c) => c.path.endsWith("/decision")),
      false,
    )
    assert.match(f.container.textContent!, /登録だけではBotは接続されません/)
  } finally {
    await f.close()
  }
})
test("an already-enrolled TOTP factor only asks for the 6-digit code", async () => {
  const f = await fixture("keys", { totpMode: "verify" })
  try {
    await f.click("パスキーを登録")
    assert.equal(f.container.querySelector("img"), null)
    assert.equal(
      f.container.querySelector("[data-testid=totp-setup-key]"),
      null,
    )
    assert.match(f.container.textContent!, /6桁のコードを入力/)
    const input = f.container.querySelector(
      "input[name=totp]",
    ) as HTMLInputElement
    input.value = "654321"
    await submitForm(f)
    assert.deepEqual(f.totp, ["factor-1:654321"])
    assert.ok(f.button("新しいパスキーを登録"))
  } finally {
    await f.close()
  }
})
test("password fallback is offered only when the server enables 併用", async () => {
  const f = await fixture("keys", { passwordFallback: true })
  try {
    await f.click("パスキーを登録")
    await f.click("パスワードで確認する")
    const input = f.container.querySelector(
      "input[name=password]",
    ) as HTMLInputElement
    assert.equal(input.type, "password")
    input.value = "fixture-only-password"
    await submitForm(f)
    assert.equal(input.value, "")
    assert.deepEqual(f.reauth, ["fixture-only-password"])
    assert.equal(f.totp.length, 0)
    await f.click("新しいパスキーを登録")
    assert.deepEqual(f.native, ["create"])
    assert.equal(f.disposed.length, 1)
  } finally {
    await f.close()
  }
})
test("a stale sign-in shows re-login guidance that returns only to /settings/bots", async () => {
  const f = await fixture("keys", { startError: "recent_login_required" })
  try {
    await f.click("パスキーを登録")
    assert.match(f.container.textContent!, /ログインから10分以内/)
    assert.equal(f.container.querySelector("input[name=totp]"), null)
    assert.equal(f.totp.length, 0)
    await f.click("ログインし直す")
    assert.deepEqual(f.signOut, [
      {
        to: "/login?next=%2Fsettings%2Fbots&mode=login",
        options: { redirectOnFailure: true },
      },
    ])
  } finally {
    await f.close()
  }
})
test("an expired first-passkey flow explains how to retry with the code", async () => {
  const f = await fixture("keys", { authorizeError: "passkey_flow_expired" })
  try {
    await f.click("パスキーを登録")
    const input = f.container.querySelector(
      "input[name=totp]",
    ) as HTMLInputElement
    input.value = "123456"
    await submitForm(f)
    assert.match(f.container.textContent!, /有効期限（5分）が切れました/)
    assert.match(f.container.textContent!, /6桁コードの入力だけで進めます/)
    assert.equal(f.button("ログインし直す"), undefined)
    assert.ok(f.button("パスキーを登録"))
  } finally {
    await f.close()
  }
})
test("TOTP input accepts full-width/space/hyphen forms and rejects others without spending the flow", async () => {
  const f = await fixture("keys", { totpMode: "verify" })
  try {
    await f.click("パスキーを登録")
    const input = f.container.querySelector(
      "input[name=totp]",
    ) as HTMLInputElement
    assert.equal(input.getAttribute("pattern"), null)
    input.value = "12a456"
    await submitForm(f)
    assert.equal(f.totp.length, 0)
    assert.match(f.container.textContent!, /6桁の数字を入力してください/)
    assert.equal(
      f.calls.some((c) => c.path.endsWith("/registration/authorize")),
      false,
    )
    input.value = "１２３-４５６"
    await submitForm(f)
    assert.deepEqual(f.totp, ["factor-1:123456"])
  } finally {
    await f.close()
  }
})
test("併用 with a stale sign-in goes straight to the password and offers re-login", async () => {
  const f = await fixture("keys", { passwordFallback: true, staleLogin: true })
  try {
    await f.click("パスキーを登録")
    assert.ok(f.container.querySelector("input[name=password]"))
    assert.equal(f.container.querySelector("input[name=totp]"), null)
    assert.ok(f.button("ログインし直す"))
  } finally {
    await f.close()
  }
})
test("last key deletion warns about losing new connections and cannot bootstrap via password again", async () => {
  const f = await fixture("keys", { registered: true })
  try {
    await f.click("削除")
    assert.match(f.container.textContent!, /最後のパスキー/)
    assert.match(f.container.textContent!, /元に戻せません/)
    await f.click("パスキーで確認して削除")
    assert.deepEqual(f.native, ["get"])
    assert.equal(f.button("パスキーを登録"), undefined)
    assert.match(f.container.textContent!, /再登録は、現在利用できません/)
  } finally {
    await f.close()
  }
})
test("unmount during native confirmation cannot post an approval, and scope selection is frozen while waiting", async () => {
  const f = await fixture("consent", { registered: true })
  let release!: () => void
  f.f.wait = new Promise((resolve) => {
    release = resolve
  })
  try {
    await f.click("パスキーで確認して接続")
    for (const input of f.container.querySelectorAll("input[type=checkbox]"))
      assert.equal((input as HTMLInputElement).disabled, true)
    await f.close()
    await act(async () => release())
    assert.equal(
      f.calls.some((c) => c.path.endsWith("/decision")),
      false,
    )
  } finally {
    if (f.container.isConnected) await f.close()
  }
})
test("unsupported browser or key API failure never hides existing Bot revoke", async () => {
  const f = await fixture("connections", { supported: false, loadError: true })
  try {
    assert.match(f.container.textContent!, /パスキーの設定を取得できません/)
    assert.ok(f.button("接続を解除"))
    await f.click("接続を解除")
    assert.equal(f.calls.filter((c) => c.path.endsWith("/revoke")).length, 1)
  } finally {
    await f.close()
  }
})

test("adding another key requires an existing-key assertion before offering creation", async () => {
  const f = await fixture("keys", { registered: true })
  try {
    await f.click("パスキーを追加")
    assert.equal(f.native.length, 0)
    assert.equal(f.button("新しいパスキーを登録"), undefined)
    await f.click("登録済みパスキーで確認")
    assert.deepEqual(f.native, ["get"])
    assert.deepEqual(
      f.calls.find((c) => c.path.endsWith("/registration/authorize"))?.body
        ?.response,
      { native: "get" },
    )
    await f.click("新しいパスキーを登録")
    assert.deepEqual(f.native, ["get", "create"])
    assert.equal(f.reauth.length, 0)
  } finally {
    await f.close()
  }
})

test("denial needs no key, while uncertain approval submission cannot be retried automatically", async () => {
  const denied = await fixture("consent", { supported: false })
  try {
    await denied.click("許可しない")
    assert.equal(denied.native.length, 0)
    const decision = denied.calls.find((c) => c.path.endsWith("/decision"))!
    assert.equal(decision.body?.decision, "deny")
    assert.equal(decision.body?.response, undefined)
  } finally {
    await denied.close()
  }
  const f = await fixture("consent", { registered: true })
  try {
    const api = f.f.api
    f.f.api = async (...args) => {
      const result = await api(...args)
      if (args[0].endsWith("/decision")) throw new Error("Response lost")
      return result
    }
    await f.click("パスキーで確認して接続")
    assert.equal(f.button("パスキーで確認して接続")?.disabled, true)
    assert.equal(f.button("許可しない")?.disabled, true)
    assert.equal(f.calls.filter((c) => c.path.endsWith("/decision")).length, 1)
    assert.match(f.container.textContent!, /接続一覧を確認/)
  } finally {
    await f.close()
  }
})

test("cancelling an in-flight key change offers a fresh status read without replaying the write", async () => {
  const f = await fixture("keys", { registered: true })
  let release!: () => void
  try {
    const api = f.f.api
    f.f.api = async (...args) => {
      const result = await api(...args)
      if (args[0].endsWith("/removal/finish"))
        await new Promise<void>((resolve) => {
          release = resolve
        })
      return result
    }
    await f.click("削除")
    await f.click("パスキーで確認して削除")
    await f.click("設定を中止")
    assert.match(f.container.textContent!, /送信済みの変更は反映されている場合/)
    await act(async () => release())
    await f.click("設定を再取得")
    assert.match(f.container.textContent!, /再登録は、現在利用できません/)
    assert.equal(
      f.calls.filter((c) => c.path.endsWith("/removal/finish")).length,
      1,
    )
  } finally {
    if (release) release()
    await f.close()
  }
})


test("connection labels show self-reported names and hosts as text; legacy rows have a nameless fallback", async () => {
  const named = await fixture("connections", { clientName: '<script>alert("x")</script>', redirectHost: "client.example" })
  try {
    const article = named.container.querySelector("article")!
    assert.equal(article.querySelector("h3")?.textContent, '<script>alert("x")</script>')
    assert.match(article.textContent!, /client\.example/)
    assert.match(article.textContent!, /自己申告/)
    assert.equal(article.querySelector("script"), null)
    assert.equal(article.querySelector("details")?.hasAttribute("open"), false)
    assert.equal(article.querySelector("a"), null)
    assert.match(article.querySelector("h3")!.className, /break-all/)
    await named.click("接続を解除")
    assert.equal(named.calls.filter(c => c.path.endsWith("/revoke")).length, 1)
  } finally { await named.close() }
  const legacy = await fixture("connections")
  try {
    assert.equal(legacy.container.querySelector("article h3")?.textContent, "名称未設定")
    assert.match(legacy.container.querySelector("article")!.textContent!, /照合コード: 1111-1111/)
  }
  finally { await legacy.close() }
})

function connectionRow(id: string, clientId: string): BotConnection {
  return {
    id, client_id: clientId, client_name: "同じ名前のBot", redirect_host: "client.example",
    scopes: ["tasks:read"], authorized_at: "2026-10-21T00:00:00Z",
    expires_at: "2027-01-01T00:00:00Z", revoked_at: null, status: "active",
  }
}

for (const sameClient of [true, false]) {
  test(`same-name/host connections remain distinguishable (${sameClient ? "same" : "different"} client) and revoke only the confirmed ID`, async () => {
    const second = "22222222-2222-4222-8222-222222222222"
    const f = await fixture("connections", { connectionRows: [
      connectionRow(request, "client-a"), connectionRow(second, sameClient ? "client-a" : "client-b"),
    ] })
    try {
      const cards = [...f.container.querySelectorAll("article")]
      assert.match(cards[0].textContent!, /照合コード: 1111-1111/)
      assert.match(cards[1].textContent!, /照合コード: 2222-2222/)
      f.f.confirmResult = false
      await act(async () => cards[0].querySelector("button")!.click())
      assert.match(f.confirmations.at(-1)!.title, /1111-1111/)
      assert.equal(f.calls.filter(c => c.path.endsWith("/revoke")).length, 0)
      f.f.confirmResult = true
      await act(async () => cards[1].querySelector("button")!.click())
      assert.match(f.confirmations.at(-1)!.title, /2222-2222/)
      assert.equal(f.confirmations.at(-1)!.title.includes("1111-1111"), false)
      assert.deepEqual(f.calls.filter(c => c.path.endsWith("/revoke")).map(c => c.path), [`/api/v1/bot/connections/${second}/revoke`])
      const updated = [...f.container.querySelectorAll("article")]
      assert.match(updated[0].textContent!, /接続中/)
      assert.equal(updated.length, 1)
      assert.equal(f.button("過去の接続")?.getAttribute("aria-expanded"), "false")
      await f.click("過去の接続")
      const removed = f.container.querySelectorAll("article")[1]
      assert.match(removed.textContent!, /解除済み/)
      assert.match(removed.textContent!, /2222-2222/)
      assert.equal(removed.querySelectorAll("button").length, 0)
    } finally { await f.close() }
  })
}

function activeConnections(count: number) {
  return Array.from({ length: count }, (_, i) => ({
    ...connectionRow(String(i + 1).padStart(8, "0") + request.slice(8), "client-a"),
    client_name: `接続先${i + 1}`,
  }))
}

async function connectionsOverLimit(onRefresh?: () => Promise<void>) {
  const rows = activeConnections(51)
  const f = await fixture("connections", { connectionRows: rows.slice(0, 50), connectionsTruncated: true })
  const api = f.f.api
  f.f.api = async (...args) => {
    const response = await api(...args)
    if (!args[0].endsWith("/connections")) return response
    await onRefresh?.()
    // 先頭の1件を解除すると、接続中の残り50件が解除履歴より先に並ぶ。
    return { connections: rows.slice(1), truncated: true }
  }
  return f
}

test("接続中が51件なら解除後に51件目を表示し、解除済みの接続を残さない", async () => {
  const f = await connectionsOverLimit()
  const names = () => [...f.container.querySelectorAll("article h3")].map(h => h.textContent)
  try {
    assert.equal(names().length, 50)
    assert.equal(names().includes("接続先51"), false)
    await f.click("接続を解除")
    assert.equal(names().at(-1), "接続先51")
    assert.equal(names().length, 50)
    assert.equal(names().includes("接続先1"), false)
    assert.match(f.container.textContent!, /最大50件/)
    assert.equal(f.calls.filter(c => c.path.endsWith("/connections")).length, 2)
    assert.equal(f.calls.filter(c => c.path.endsWith("/revoke")).length, 1)
  } finally { await f.close() }
})

test("解除後の再取得中・失敗時は接続なしと表示せず、一覧だけを再試行する", async () => {
  let fail!: () => void
  const waiting = new Promise<void>((_, reject) => { fail = () => reject(new Error("Offline")) })
  let attempts = 0
  const f = await connectionsOverLimit(async () => {
    if (++attempts === 1) await waiting
  })
  try {
    await f.click("接続を解除")
    assert.equal(attempts, 1)
    assert.match(f.container.textContent!, /接続を解除しました/)
    assert.match(f.container.textContent!, /Bot接続を確認しています/)
    assert.doesNotMatch(f.container.textContent!, /接続しているBotはありません/)
    await act(async () => fail())
    assert.match(f.container.textContent!, /接続を解除しました/)
    assert.match(f.container.textContent!, /Bot接続を取得できませんでした/)
    assert.doesNotMatch(f.container.textContent!, /接続しているBotはありません|接続解除を確認できませんでした/)
    await f.click("もう一度試す")
    assert.equal(attempts, 2)
    assert.match(f.container.textContent!, /接続先51/)
    assert.doesNotMatch(f.container.textContent!, /Bot接続を取得できませんでした/)
    assert.equal(f.calls.filter(c => c.path.endsWith("/revoke")).length, 1)
  } finally { await f.close() }
})

test("接続中がちょうど50件で打ち切りがなければ解除後も再取得しない", async () => {
  const f = await fixture("connections", { connectionRows: activeConnections(50) })
  try {
    await f.click("接続を解除")
    assert.equal(f.container.querySelectorAll("article").length, 49)
    assert.equal(f.calls.filter(c => c.path.endsWith("/connections")).length, 1)
  } finally { await f.close() }
})

test("履歴が多い場合も表示中の接続件数と取得上限を混同しない", async () => {
  const f = await fixture("connections", { connectionsTruncated: true, connectionRows: [
    connectionRow(request, "client-a"),
    ...Array.from({ length: 49 }, (_, i) => ({
      ...connectionRow(String(i + 1).padStart(8, "0") + request.slice(8), "client-b"),
      status: "revoked" as const,
    })),
  ] })
  try {
    assert.equal(f.container.querySelectorAll("article").length, 1)
    assert.doesNotMatch(f.container.textContent!, /50件/)
    await f.click("過去の接続")
    assert.equal(f.container.querySelectorAll("article").length, 50)
    assert.match(f.container.textContent!, /50件/)
    await f.click("過去の接続")
    await f.click("接続を解除")
    assert.match(f.container.textContent!, /接続しているBotはありません/)
    assert.equal(f.calls.filter(c => c.path.endsWith("/connections")).length, 1)
  } finally { await f.close() }
})

test("colliding display prefixes are extended in both the card and confirmation", async () => {
  const second = "11111111-2222-4111-8111-111111111111"
  const f = await fixture("connections", { connectionRows: [connectionRow(request, "client-a"), connectionRow(second, "client-a")] })
  try {
    const cards = [...f.container.querySelectorAll("article")]
    assert.match(cards[0].textContent!, /照合コード: 1111-1111-1111/)
    assert.match(cards[1].textContent!, /照合コード: 1111-1111-2222/)
    await act(async () => cards[1].querySelector("button")!.click())
    assert.match(f.confirmations.at(-1)!.title, /1111-1111-2222/)
    assert.equal(cards[1].querySelector("script"), null)
  } finally { await f.close() }
})

test("revocation progress uses the same accessible name as the visible busy label", async () => {
  const f = await fixture("connections")
  let release!: () => void
  const waiting = new Promise<void>(resolve => { release = resolve })
  const api = f.f.api
  f.f.api = async (...args) => {
    const response = await api(...args)
    if (args[0].endsWith("/revoke")) await waiting
    return response
  }
  try {
    await f.click("接続を解除")
    const button = f.button("解除中…")!
    assert.ok(button)
    assert.equal(button.getAttribute("aria-label"), "解除中…")
    assert.equal(button.disabled, true)
    await act(async () => release())
    assert.match(f.container.textContent!, /接続を解除しました/)
    assert.equal(f.container.querySelectorAll("article").length, 0)
    assert.match(f.container.textContent!, /接続しているBotはありません/)
    assert.ok(f.container.querySelector('a[href="#bot-connect-guide"]'))
    assert.equal(f.calls.filter(c => c.path.endsWith("/revoke")).length, 1)
  } finally {
    await act(async () => release())
    await f.close()
  }
})

test("connection guide offers a protected Grok prompt link without starting auth or MCP", async () => {
  const f = await fixture("connections", { workersUrl: "https://production.example.invalid/" })
  try {
    const link = [...f.container.querySelectorAll("a")].find(a => a.textContent === "Grok Botで接続")!
    assert.ok(link)
    assert.equal(link.getAttribute("target"), "_blank")
    assert.equal(link.getAttribute("rel"), "noopener noreferrer")
    const url = new URL(link.href)
    assert.equal(url.origin, "https://cursor.com")
    assert.deepEqual([...url.searchParams.keys()], ["text"])
    assert.ok(url.searchParams.get("text")?.includes("https://production.example.invalid/mcp"))
    assert.ok([...f.container.querySelectorAll("[id]")].some(el => el.id === link.getAttribute("aria-describedby")))
    assert.match(f.container.textContent!, /確認して送信/)
    assert.equal(f.calls.some(c => /consents|authorize|\/mcp/.test(c.path)), false)
    await f.click("MCP URLをコピー")
    assert.deepEqual(f.copied, ["https://production.example.invalid/mcp"])
  } finally { await f.close() }
})

test("connection guide copies the environment URL without starting auth or MCP", async () => {
  const f = await fixture("connections", { workersUrl: "https://staging.example.invalid/" })
  try {
    assert.match(f.container.textContent!, /AIアシスタントと接続/)
    const callsBefore = f.calls.length
    await f.click("MCP URLをコピー")
    assert.deepEqual(f.copied, ["https://staging.example.invalid/mcp"])
    assert.match(f.container.textContent!, /MCP URLをコピーしました/)
    assert.equal(f.calls.length, callsBefore)
    assert.deepEqual(f.native, [])
    assert.deepEqual(f.reauth, [])
    assert.deepEqual([...f.container.querySelectorAll("a[href^='https:']")].map(a => a.textContent), ["Grok Botで接続"])
  } finally { await f.close() }
})

test("copy denial or missing Clipboard keeps a selectable URL and never prints exception text", async () => {
  const f = await fixture("connections")
  try {
    f.f.clipboardFails = true
    await f.click("MCP URLをコピー")
    assert.match(f.container.textContent!, /手動でコピー/)
    assert.equal(f.container.textContent!.includes("fixture-clipboard-private-error"), false)
    const field = f.container.querySelector<HTMLInputElement>("input[aria-label='MCPサーバーURL']")!
    assert.ok(field)
    assert.equal(field.readOnly, true)
    field.focus()
    assert.equal(field.selectionEnd, field.value.length)
    assert.equal(field.selectionStart, 0)
    Object.defineProperty(win.navigator, "clipboard", { configurable: true, value: undefined })
    await f.click("MCP URLをコピー")
    assert.match(f.container.textContent!, /手動でコピー/)
    assert.deepEqual(f.copied, [])
  } finally { await f.close() }
})

test("pending clipboard permission disables repeat copies until the result is known", async () => {
  const f = await fixture("connections", { registered: true })
  let release!: () => void
  f.f.clipboardWait = new Promise<void>(resolve => { release = resolve })
  try {
    assert.equal(f.button("パスキーを登録"), undefined)
    await f.click("MCP URLをコピー")
    assert.equal(f.button("コピー中…")?.disabled, true)
    assert.deepEqual(f.copied, [])
    await act(async () => release())
    assert.equal(f.button("MCP URLをコピー")?.disabled, false)
    assert.deepEqual(f.copied, ["https://worker.example.invalid/mcp"])
  } finally {
    await act(async () => release())
    await f.close()
  }
})

test("invalid MCP configuration shows no raw URL or copy control and keeps revocation available", async () => {
  const f = await fixture("connections", { workersUrl: "https://worker.example.invalid/?token=fixture-private-value" })
  try {
    assert.equal(f.button("MCP URLをコピー"), undefined)
    assert.equal([...f.container.querySelectorAll("a")].some(a => a.textContent === "Grok Botで接続"), false)
    assert.match(f.container.textContent!, /接続用URLを表示できません/)
    assert.equal(f.container.textContent!.includes("fixture-private-value"), false)
    assert.ok(f.button("接続を解除"))
  } finally { await f.close() }
})

test("guide leads to the existing first-passkey TOTP flow without duplicating registration", async () => {
  const f = await fixture("connections")
  try {
    assert.equal(f.container.querySelector("a[href='#bot-passkey-title']")?.textContent, "Bot用パスキーを確認・登録")
    assert.equal(f.calls.filter(c => c.path === "/api/v1/bot/passkeys").length, 1)
    await f.click("パスキーを登録")
    assert.match(f.container.textContent!, /認証アプリで登録を確認/)
    assert.equal(f.calls.filter(c => c.path.endsWith("/registration/start")).length, 1)
  } finally { await f.close() }
})

test("revocation confirmation keeps both the Bot name and code, including legacy and text-only names", async () => {
  for (const clientName of [null, "同じ名前のBot", '<script>alert("fixture")</script>']) {
    const f = await fixture("connections", { clientName })
    try {
      f.f.confirmResult = false
      await f.click("接続を解除")
      const title = f.confirmations.at(-1)!.title
      assert.equal(title.includes(clientName || "名称未設定"), true)
      assert.match(title, /照合コード 1111-1111/)
      assert.equal(f.calls.filter(c => c.path.endsWith("/revoke")).length, 0)
    } finally { await f.close() }
  }
})

test("Document body reading and Muse request creation need explicit checkbox consent", async () => {
  const scopes = ["tasks:read", "documents:read", "bot_requests:create"]
  const f = await fixture("consent", { registered: true, requestedScopes: scopes, availableScopes: scopes })
  try {
    assert.equal(checkbox(f, "tasks:read").checked, true)
    for (const scope of ["documents:read", "bot_requests:create"]) {
      assert.equal(checkbox(f, scope).checked, false)
      assert.equal(checkbox(f, scope).disabled, false)
      await act(async () => checkbox(f, scope).click())
    }
    assert.match(f.container.textContent!, /別のBot接続が作成/)
    assert.match(f.container.textContent!, /保存は完了ではありません/)
    await f.click("パスキーで確認して接続")
    assert.deepEqual(f.calls.find(c => c.path.endsWith("/decision"))?.body?.scopes, scopes)
  } finally { await f.close() }
})

test("Document append consent explains the required body read permission and stays opt-in", async () => {
  const scopes = ["documents:read", "documents:append"]
  const f = await fixture("consent", { registered: true, requestedScopes: scopes, availableScopes: scopes })
  try {
    assert.match(f.container.textContent!, /ドキュメントとシートに追記（上書き・削除はしない）/)
    assert.match(f.container.textContent!, /本文の読み取りも一緒に選んでください/)
    assert.match(f.container.textContent!, /既存の内容の書き換え・削除、公開はしません/)
    assert.equal(checkbox(f, "documents:append").checked, false)
    assert.equal(checkbox(f, "documents:read").checked, false)
    await act(async () => checkbox(f, "documents:append").click())
    // The guidance must not silently add read consent on the owner's behalf.
    assert.equal(checkbox(f, "documents:read").checked, false)
    await act(async () => checkbox(f, "documents:read").click())
    await f.click("パスキーで確認して接続")
    assert.deepEqual(f.calls.find(c => c.path.endsWith("/decision"))?.body?.scopes, ["documents:append", "documents:read"])
  } finally { await f.close() }
})

test("consent distinguishes native confirmation from saving and focuses the failure by the actions", async () => {
  const f = await fixture("consent", { registered: true })
  let finishNative!: () => void, finishDecision!: () => void
  try {
    f.f.wait = new Promise<void>(resolve => { finishNative = resolve })
    const api = f.f.api
    f.f.api = async (...args) => {
      const result = await api(...args)
      if (args[0].endsWith("/decision")) {
        await new Promise<void>(resolve => { finishDecision = resolve })
        throw new Error("PRIVATE_RESPONSE")
      }
      return result
    }
    await f.click("パスキーで確認して接続")
    assert.match(f.container.textContent!, /端末で接続を確認しています/)
    assert.equal(f.calls.filter(c => c.path.endsWith("/decision")).length, 0)
    await act(async () => finishNative())
    assert.match(f.container.textContent!, /ReNoteに接続を保存しています/)
    await act(async () => finishDecision())
    const alert = f.container.querySelector('[role="alert"]')!
    assert.ok(alert.closest("form"), "failure stays beside the consent actions")
    assert.equal(document.activeElement, alert)
    assert.match(alert.textContent!, /接続一覧/)
    assert.doesNotMatch(f.container.textContent!, /PRIVATE_RESPONSE/)
    assert.equal(f.button("パスキーで確認して接続")?.disabled, true)
    assert.equal(f.button("許可しない")?.disabled, true)
    await f.click("パスキーで確認して接続")
    assert.equal(f.calls.filter(c => c.path.endsWith("/decision")).length, 1)
  } finally {
    await f.close()
  }
})

test("consent 503 shows only allowlisted investigation codes and ignores raw details", async () => {
  for (const details of [
    {stage:"connection_save",reason:"db_permissions",message:"PRIVATE_DETAIL"},
    {stage:"PRIVATE_STAGE",reason:"PRIVATE_REASON"},
  ]) {
    const f = await fixture("consent", {registered:true})
    try {
      const api=f.f.api
      f.f.api=async (...args)=>{
        const result=await api(...args)
        if(args[0].endsWith("/decision")) throw new (globalThis as unknown as {
          __ApiException: new (status:number,error:object)=>Error
        }).__ApiException(503,{code:"temporarily_unavailable",message:"PRIVATE_MESSAGE",details})
        return result
      }
      await f.click("パスキーで確認して接続")
      const alert=f.container.querySelector('[role="alert"]')!
      assert.doesNotMatch(alert.textContent!,/PRIVATE_/)
      assert.equal(alert.textContent!.includes("connection_save/db_permissions"),details.stage==="connection_save")
      assert.equal(f.calls.filter(c=>c.path.endsWith("/decision")).length,1)
    } finally { await f.close() }
  }
})

test("文脈パックの読み取りは説明を確認して個別に許可する", async () => {
  const scopes = ["context:read", "documents:read"]
  const f = await fixture("consent", { registered: true, requestedScopes: scopes, availableScopes: scopes })
  try {
    assert.match(f.container.textContent!, /文脈パック.*メモ.*保護中/s)
    assert.equal(checkbox(f, "context:read").checked, false)
    await act(async () => checkbox(f, "context:read").click())
    assert.equal(checkbox(f, "documents:read").checked, false)
    await f.click("パスキーで確認して接続")
    assert.deepEqual(f.calls.find(c => c.path.endsWith("/decision"))?.body?.scopes, ["context:read"])
  } finally { await f.close() }
})
