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
const win = new Window()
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
  } }],
  stdin: { resolveDir: frontend, loader: "tsx", contents: `
    import { ReNoteLandingPage } from "./src/components/landing/ReNoteLandingPage"
    export { act } from "react"
    export { createRoot } from "react-dom/client"
    export const page = () => <ReNoteLandingPage />
  ` },
})
Object.assign(globalThis, {
  window: win, document: win.document, localStorage: win.localStorage,
  IS_REACT_ACT_ENVIRONMENT: true,
})
const { act, createRoot, page } = req(outfile)
const container = win.document.createElement("div")
win.document.body.append(container)
const forbidden = /\/posts|#publishing|test uesr|記事とスライド|公開プロフィール|有料|課金|料金|決済|[0-9]円|[$¥￥€£]\s*\d|\b(pricing|paid plans?|billing|subscription|checkout|payments?)\b/i

test("landing content and destinations stay complete in both languages", async t => {
  const root = createRoot(container)
  t.after(async () => { await act(() => root.unmount()) })
  await act(() => root.render(page()))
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
