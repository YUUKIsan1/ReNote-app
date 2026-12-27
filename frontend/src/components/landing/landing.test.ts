import assert from "node:assert/strict"
import { existsSync, mkdtempSync, rmSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, test } from "node:test"
import { fileURLToPath } from "node:url"
import { build, stop } from "esbuild"
import { Window } from "happy-dom"
import { localeData, localeKey, stages } from "./locale-data.ts"
import { samples } from "./preview-data.ts"

const frontend = fileURLToPath(new URL("../../../", import.meta.url))
const dir = mkdtempSync(join(tmpdir(), "landing-"))
const outfile = join(dir, "landing.cjs")
const win = new Window({ url: "https://example.test/" })
const req = createRequire(import.meta.url)
after(() => {
  stop()
  win.happyDOM.close()
  rmSync(dir, { recursive: true, force: true })
})

await build({
  absWorkingDir: frontend, outfile, platform: "node", jsx: "automatic", bundle: true,
  loader: { ".css": "empty" },
  plugins: [{ name: "shared-react", setup(b) {
    b.onResolve({ filter: /^(?:react|react-dom)(?:\/.*)?$/ }, a => ({ path: req.resolve(a.path), external: true }))
    // Only Next links perform client navigation. Keep the layout mounted
    // while the pathname changes so StartupSplash retains its initial route.
    b.onResolve({ filter: /^next\/(link|navigation)$/ }, a => ({ path: a.path, namespace: "router" }))
    b.onLoad({ filter: /.*/, namespace: "router" }, () => ({
      loader: "tsx", resolveDir: frontend, contents: `
        export const usePathname = () => window.location.pathname
        export default function Link(props) {
          return <a {...props} onClick={event => {
            event.preventDefault()
            window.history.pushState(null, "", props.href)
          }} />
        }
      `,
    }))
  } }],
  stdin: { resolveDir: frontend, loader: "tsx", contents: `
    import { ReNoteLandingPage } from "./src/components/landing/ReNoteLandingPage"
    import { StartupSplash } from "./src/components/layout/AppSplash"
    export { act } from "react"
    export { createRoot } from "react-dom/client"
    export const page = () => <>{window.location.pathname === "/" && <ReNoteLandingPage />}<StartupSplash /></>
  ` },
})
Object.assign(globalThis, {
  window: win, document: win.document, localStorage: win.localStorage,
  requestAnimationFrame: win.requestAnimationFrame.bind(win),
  cancelAnimationFrame: win.cancelAnimationFrame.bind(win),
  IS_REACT_ACT_ENVIRONMENT: true,
})
const { act, createRoot, page } = req(outfile)
const container = win.document.createElement("div")
win.document.body.append(container)
// Prevent the test browser from following ordinary anchors over the network.
container.addEventListener("click", event => event.preventDefault())
const forbidden = /\/posts|#publishing|test uesr|記事とスライド|公開プロフィール|有料|課金|料金|決済|[0-9]円|[$¥￥€£]\s*\d|\b(pricing|paid plans?|billing|subscription|checkout|payments?)\b/i

async function mount(t, path = "/") {
  win.history.replaceState(null, "", path)
  win.localStorage.clear()
  win.sessionStorage.clear()
  const root = createRoot(container)
  t.after(async () => { await act(() => root.unmount()) })
  await act(() => root.render(page()))
  return root
}

test("landing content and destinations stay complete in both languages", async t => {
  await mount(t)
  for (const locale of ["ja", "en"] as const) {
    const copy = localeData[locale]
    if (locale === "en") {
      await act(() => container.querySelector("header button")!.click())
      assert.equal(win.localStorage.getItem("renote-landing-locale"), "en")
    }
    assert.equal(localeKey, "renote-landing-locale")
    assert.equal(win.document.documentElement.lang, locale)
    assert.equal(win.document.title, copy.metadata.title)
    assert.equal(container.querySelectorAll("h1").length, 1)
    assert.equal(container.querySelectorAll("#features article").length, 6)
    assert.equal(container.querySelectorAll("#workflow li").length, 4)
    assert.equal(container.querySelectorAll("#trust h3").length, 4)
    assert.equal(container.querySelectorAll("#faq summary").length, 5)
    assert.doesNotMatch(JSON.stringify([copy, samples[locale]]), forbidden)
    const tabs = container.querySelectorAll('[role="tablist"] [role="tab"]')
    assert.equal(tabs.length, 5)
    for (const [i, stage] of stages.entries()) {
      if (i > 0) {
        await act(() => {
          tabs[i - 1].dispatchEvent(new win.KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }))
        })
        assert.equal(win.document.activeElement, tabs[i])
      }
      assert.equal(tabs[i].getAttribute("aria-label"), copy.tabs[stage])
      assert.equal(tabs[i].getAttribute("aria-selected"), "true")
      assert.equal(container.querySelectorAll('[role="tab"][aria-selected="true"]').length, 1)
      const panel = win.document.getElementById(tabs[i].getAttribute("aria-controls")!)!
      assert.equal(panel.hidden, false)
      assert.ok(panel.textContent.includes([samples[locale].title, samples[locale].event, samples[locale].convert, "25:00", samples[locale].unlock][i]))
      assert.equal(container.querySelector("img, [role=dialog], #publishing"), null)
      assert.doesNotMatch(container.innerHTML, forbidden)
      const urls = new Set([...container.querySelectorAll("a")].map(a => a.getAttribute("href")))
      assert.deepEqual(urls, new Set(["#top", "#features", "#workflow", "#trust", "#faq", "/login", "/login?next=%2Fdashboard", "/terms", "/privacy", "/contact"]))
      for (const href of urls) {
        if (href!.startsWith("#")) assert.ok(container.querySelector(href!))
        else assert.ok(existsSync(join(frontend, "src/app", href!.split("?")[0], "page.tsx")))
      }
    }
    await act(() => tabs[0].click())
  }
})

const switchLanguage = () => act(() => container.querySelector("header button")!.click())

for (const locale of ["ja", "en"] as const) {
  test(locale + " restores the previous sentence and undoes the change in the editor", async t => {
    await mount(t)
    if (locale === "en") await switchLanguage()
    const sample = samples[locale]
    const sentence = () => container.querySelector('#panel-document p[aria-live="polite"]')!.textContent
    const action = () => container.querySelector("#panel-document button")!
    assert.equal(sentence(), sample.after)
    assert.equal(action().textContent, sample.restore)
    await act(() => action().click())
    assert.equal(sentence(), sample.before)
    assert.equal(action().textContent, sample.undo)
    await act(() => action().click())
    assert.equal(sentence(), sample.after)
    assert.equal(action().textContent, sample.restore)
  })

  test(locale + " mobile menu toggles, closes on selection and returns focus on Escape", async t => {
    await mount(t)
    if (locale === "en") await switchLanguage()
    const toggle = container.querySelector('button[aria-controls="mobile-links"]')!
    const menu = container.querySelector("#mobile-links")!
    const section = menu.querySelector('a[href="#features"]')!
    const check = open => {
      assert.equal(menu.hidden, !open)
      assert.equal(toggle.getAttribute("aria-expanded"), String(open))
      assert.equal(toggle.getAttribute("aria-label"), open ? localeData[locale].close : localeData[locale].menu)
    }
    check(false)
    await act(() => toggle.click())
    check(true)
    await act(() => toggle.click())
    check(false)
    await act(() => toggle.click())
    check(true)
    await act(() => section.click())
    check(false)
    await act(() => toggle.click())
    check(true)
    section.focus()
    assert.equal(win.document.activeElement, section)
    await act(() => {
      section.dispatchEvent(new win.KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
    })
    check(false)
    assert.equal(win.document.activeElement, toggle)
  })

  test(locale + " describes device lock and the limits of offline editing", async t => {
    await mount(t)
    if (locale === "en") await switchLanguage()
    const trust = container.querySelector("#trust")!.textContent
    const faq = container.querySelector("#faq details:nth-of-type(2) p")!.textContent
    assert.doesNotMatch(trust, /検討中|検討しています|まだ利用できません|under consideration|not available yet/i)
    assert.match(trust, locale === "ja" ? /初期.*オフ.*端末ごと.*PIN.*生体認証/ : /off by default.*PIN.*each device.*biometric/i)
    assert.match(faq, locale === "ja" ? /保護されていないメモ.*読.*新しいメモ.*作成/ : /read unprotected memos.*create new memos/i)
    assert.match(faq, locale === "ja" ? /対応するドキュメント.*編集/ : /edit supported documents/i)
    assert.match(faq, locale === "ja" ? /既存のメモ.*編集.*接続/ : /editing existing memos requires a connection/i)
  })

  for (const [href, destinationTitle] of Object.entries({
    "/terms": "利用規約 | ReNote",
    "/privacy": "プライバシーポリシー | ReNote",
    "/contact": "お問い合わせ | ReNote",
  })) {
    test(locale + " landing cleanup preserves metadata already set by " + href, async t => {
      const originalTitle = win.document.title
      const description = win.document.createElement("meta")
      description.name = "description"
      win.document.head.append(description)
      t.after(() => {
        description.remove()
        win.document.title = originalTitle
      })
      const root = await mount(t)
      if (locale === "en") await switchLanguage()
      assert.equal(win.document.title, localeData[locale].metadata.title)
      assert.equal(description.content, localeData[locale].metadata.description)
      await act(() => container.querySelector('footer a[href="' + href + '"]')!.click())
      assert.equal(win.location.pathname, href)

      // The router can commit the new head before the landing effect cleans up.
      win.document.title = destinationTitle
      description.content = "Destination description"
      await act(() => root.render(page()))
      assert.equal(container.querySelector("#top"), null)
      assert.equal(win.document.title, destinationTitle)
      assert.equal(description.content, "Destination description")
    })
  }

  test(locale + " first signup navigates to login without showing the startup splash", async t => {
    const root = await mount(t)
    if (locale === "en") await switchLanguage()
    const start = container.querySelector('main a[href="/login?next=%2Fdashboard"]')!
    assert.equal(start.textContent, localeData[locale].start)
    assert.equal(container.querySelector(".app-splash"), null)
    await act(() => start.click())
    assert.equal(win.location.pathname + win.location.search, "/login?next=%2Fdashboard")
    await act(() => root.render(page()))
    assert.equal(container.querySelector("#top"), null)
    assert.equal(container.querySelector(".app-splash"), null)
    assert.equal(win.sessionStorage.getItem("renote-splash-shown"), null)
  })
}

test("reopening the landing restores the chosen language and metadata in both directions", async t => {
  const root = await mount(t)
  for (const locale of ["en", "ja"] as const) {
    await switchLanguage()
    assert.equal(win.localStorage.getItem(localeKey), locale)
    await act(() => root.render(null))
    await act(() => root.render(page()))
    await act(async () => { await new Promise(resolve => win.requestAnimationFrame(resolve)) })
    assert.equal(container.querySelector("#top")!.lang, locale)
    assert.equal(win.document.documentElement.lang, locale)
    assert.equal(win.document.title, localeData[locale].metadata.title)
    assert.equal(container.querySelector("h1")!.textContent, localeData[locale].hero.join(""))
  }
})

test("cleanup restores the previous title when the destination has not set one yet", async t => {
  const previousTitle = win.document.title
  const root = await mount(t)
  await switchLanguage()
  assert.equal(win.document.title, localeData.en.metadata.title)
  await act(() => root.render(null))
  assert.equal(win.document.title, previousTitle)
})

test("a direct app startup still shows the splash", async t => {
  await mount(t, "/login")
  assert.ok(container.querySelector(".app-splash"))
})
