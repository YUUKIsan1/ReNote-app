import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, test, type TestContext } from "node:test"
import { fileURLToPath } from "node:url"
import { build, stop } from "esbuild"
import { Window } from "happy-dom"

const frontend = fileURLToPath(new URL("../../../", import.meta.url))
const requireFrontend = createRequire(import.meta.url)
const dir = mkdtempSync(join(tmpdir(), "renote-email-auth-"))
const outfile = join(dir, "form.cjs")
after(() => { stop(); rmSync(dir, { recursive: true, force: true }) })

// Render the real form, with no navigation or external authentication.
await build({
  absWorkingDir: frontend, outfile, platform: "node", format: "cjs", bundle: true,
  stdin: {
    contents: `export { EmailAuthForm } from "./src/components/auth/EmailAuthForm"
      export { auth } from "@/lib/supabase/client"`,
    resolveDir: frontend,
  },
  plugins: [{ name: "email-auth", setup(bundle) {
    bundle.onResolve({ filter: /^react(\/|$)/ }, args => ({ path: requireFrontend.resolve(args.path), external: true }))
    bundle.onResolve({ filter: /^(next\/navigation|@\/lib\/supabase\/client)$/ }, args => ({ path: args.path, namespace: "mock" }))
    bundle.onLoad({ filter: /.*/, namespace: "mock" }, args => ({
      contents: args.path === "next/navigation"
        ? "export const useRouter = () => ({ replace() {} }), useSearchParams = () => new URLSearchParams()"
        : "export const auth = {}, createSupabaseBrowserClient = () => ({ auth })",
    }))
  } }],
})

const win = new Window({ url: "https://app.example/login" })
Object.assign(globalThis, { window: win, document: win.document, IS_REACT_ACT_ENVIRONMENT: true })
after(() => win.happyDOM.close())
const { act, createElement } = requireFrontend("react")
const { createRoot } = requireFrontend("react-dom/client")
const { EmailAuthForm, auth } = requireFrontend(outfile)

async function mount(t: TestContext, initialMode: "login" | "signup") {
  const container = win.document.createElement("div")
  win.document.body.append(container)
  const root = createRoot(container)
  t.after(async () => {
    await act(async () => root.unmount())
    container.remove()
  })
  await act(async () => root.render(createElement(EmailAuthForm, { initialMode })))
  const button = (name: string) => {
    const node = [...container.querySelectorAll("button")].find(b => (b.getAttribute("aria-label") ?? b.textContent) === name)
    assert.ok(node, `Missing button: ${name}`)
    return node
  }
  async function fill(autocomplete: string, value: string) {
    const input = container.querySelector(`input[autocomplete="${autocomplete}"]`)
    assert.ok(input)
    await act(async () => {
      Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, "value")!.set!.call(input, value)
      input.dispatchEvent(new win.Event("input", { bubbles: true }))
    })
  }
  const click = async (name: string) => act(async () => button(name).click())
  return { container, button, click, fill }
}

for (const mode of ["login", "signup"] as const) {
  test(`EmailAuthForm ${mode}: toggling preserves input and autocomplete hints without submitting, submit masks immediately`, async t => {
    const { container, button, click, fill } = await mount(t, mode)
    const signup = mode === "signup"
    const autocomplete = signup ? "new-password" : "current-password"
    const password = container.querySelector('input[type="password"]')
    assert.ok(password instanceof win.HTMLInputElement && password.id)
    const toggle = button("パスワードを表示")
    assert.equal(toggle.type, "button")
    assert.equal(toggle.getAttribute("aria-controls"), password.id)
    const submitted = t.mock.fn()
    container.querySelector("form")!.addEventListener("submit", submitted)
    const pending = Promise.withResolvers()
    const authenticate = t.mock.fn<(input: { password: string }) => Promise<unknown>>(() => pending.promise)
    auth[signup ? "signUp" : "signInWithPassword"] = authenticate
    if (signup) {
      await fill("name", "テスト")
      await fill("username", "tester")
    }
    await fill("email", "tester@example.invalid")
    await fill(autocomplete, "fixture-only")
    for (const visible of [true, false, true]) {
      await click(visible ? "パスワードを表示" : "パスワードを隠す")
      assert.ok(container.querySelector(`input[autocomplete="${autocomplete}"]`) === password)
      assert.equal(password.type, visible ? "text" : "password")
      assert.equal(password.value, "fixture-only")
      assert.ok(button(visible ? "パスワードを隠す" : "パスワードを表示") === toggle)
    }
    assert.equal(submitted.mock.callCount(), 0)
    assert.equal(authenticate.mock.callCount(), 0)
    await click(signup ? "アカウントを作成" : "ログインする")
    assert.equal(submitted.mock.callCount(), 1)
    assert.equal(authenticate.mock.callCount(), 1)
    assert.equal(authenticate.mock.calls[0].arguments[0].password, "fixture-only")
    assert.equal(password.type, "password")
    assert.equal(password.getAttribute("autocomplete"), autocomplete)
    assert.ok(button("パスワードを表示") === toggle)
    await act(async () => pending.resolve({ error: { code: "invalid_credentials", message: "テスト" } }))
  })
}

test("EmailAuthForm masks on both mode switches and omits the password and toggle during reset", async t => {
  const { container, button, click, fill } = await mount(t, "login")
  await fill("current-password", "fixture-only")
  for (const tab of ["初めての方", "ログイン"]) {
    await click("パスワードを表示")
    button("パスワードを隠す")
    await click(tab)
    assert.equal(button(tab).getAttribute("aria-pressed"), "true")
    const masked = container.querySelector('input[type="password"]')
    assert.ok(masked instanceof win.HTMLInputElement)
    assert.equal(masked.value, "fixture-only")
    button("パスワードを表示")
  }
  await click("パスワードを表示")
  await click("パスワードを忘れた")
  button("再設定メールを送る")
  assert.equal(container.querySelector("input:not([type=email])"), null)
  assert.equal(container.querySelector('button[aria-controls], button[aria-label^="パスワードを"]'), null)
  await click("ログインに戻る")
  assert.ok(container.querySelector('input[type="password"]'))
  button("パスワードを表示")
})
