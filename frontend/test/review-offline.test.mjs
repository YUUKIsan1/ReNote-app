import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, test } from "node:test"
import { build } from "esbuild"
import { checkMemoRaces, serveMemoTabs } from "./memo-races.mjs"

// Next shares a renderer per build directory, even across different HTTP
// ports. Closing it between cases breaks the next client-side navigation.
const apps = []
after(async () => {
  for (const app of apps) await app.close()
})

async function nextHandler(port) {
  const { default: next } = await import("next")
  const app = next({ dev: false, hostname: "127.0.0.1", port })
  apps.push(app)
  await app.prepare()
  return app.getRequestHandler()
}

// Keep the controller page open so it can inspect even a script-free fallback.
async function checkNavigations() {
  const check = (ok, message) => { if (!ok) throw new Error(message) }
  const waitFor = async (ready, message) => {
    const deadline = Date.now() + 10000
    while (!ready()) {
      check(Date.now() < deadline, message)
      await new Promise(resolve => setTimeout(resolve, 25))
    }
  }
  await navigator.serviceWorker.register("/sw.js")
  await navigator.serviceWorker.ready
  await waitFor(() => navigator.serviceWorker.controller, "worker did not claim the page")
  const view = window.open("about:blank")
  check(view, "test tab unavailable")
  const navigate = async action => {
    const previous = view.document
    action()
    await waitFor(() => view.document !== previous && view.document.readyState === "complete", "navigation stalled")
    check(view.navigator.serviceWorker.controller, "uncontrolled navigation")
  }
  const path = "/s/ExampleShareToken1234567?source=fixture"
  const open = url => navigate(() => { view.location.href = url })
  const mode = name => fetch("/mode/" + name, { method: "POST" })
  const checkFallback = step => {
    const doc = view.document
    check(!doc.querySelector("script, iframe, form") && !doc.body.innerText.includes("PRIVATE"), step + ": private shell")
    check(doc.querySelector("a")?.href === location.origin + path, step + ": missing retry")
    check(!doc.body.innerHTML.includes("ExampleShareToken"), step + ": reflected link")
    check(!sessionStorage.getItem("privateRead"), step + ": read the offline library")
  }
  await open(path)
  checkFallback("direct")
  await navigate(() => view.location.reload())
  checkFallback("reload")
  await mode("slow")
  const started = Date.now()
  await navigate(() => view.location.reload())
  check(Date.now() - started >= 2700, "slow navigation did not wait for the network")
  checkFallback("timeout")
  await mode("ready")
  await navigate(() => view.document.querySelector("a").click())
  check(view.document.body.innerText === "Online review", "retry failed")
  await mode("offline")
  await open("/documents/1")
  check(view.document.body.innerText.includes("PRIVATE"), "ordinary offline route lost its fallback")
  check(sessionStorage.getItem("privateRead") === "1", "private read sentinel was not active")
  view.close()
}

async function checkInChrome(t, checkPage, setup) {
  let handle, controllerOpened = false
  const result = Promise.withResolvers()
  const server = createServer((req, res) => {
    const path = new URL(req.url, "http://localhost").pathname
    res.setHeader("Cache-Control", "no-store")
    if (path === "/result") {
      let text = ""
      req.on("data", chunk => { text += chunk })
      req.on("end", () => { res.end(); result.resolve(text) })
      return
    }
    if (path === "/" && !controllerOpened) {
      controllerOpened = true
      res.setHeader("Content-Type", "text/html; charset=utf-8")
      return res.end(`<script>
        const report = body => fetch("/result", {method:"POST", body});
        (${checkPage.toString()})().then(() => report("ok"), error => report(error.message))
      </script>`)
    }
    handle(req, res, path)
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  t.after(() => {
    server.close()
    server.closeAllConnections()
  })
  handle = await setup(server.address().port, result.reject)
  const profile = await mkdtemp(join(tmpdir(), "review-offline-"))
  const chrome = spawn(process.env.CHROME_BIN || "google-chrome", [
    "--headless", "--disable-background-networking", "--disable-popup-blocking", "--no-first-run",
    "--user-data-dir=" + profile, "http://127.0.0.1:" + server.address().port,
  ], { stdio: "ignore" })
  chrome.on("error", result.reject)
  chrome.on("exit", code => result.reject(new Error("Chrome exited: " + code)))
  t.after(async () => {
    if (chrome.kill()) await once(chrome, "exit")
    await rm(profile, { recursive: true, force: true, maxRetries: 3 })
  })
  assert.equal(await result.promise, "ok")
}

test("two tabs exclude pre-protection memo responses from editors and offline search", { timeout: 45000 },
  t => checkInChrome(t, checkMemoRaces, serveMemoTabs))

test("review links under Service Worker control never open the private offline library", { timeout: 45000 }, async t => {
  // Bundle the real worker and Serwist. Stand in for the private app with a
  // detectable offline shell so any read or replay attempt fails this test.
  const worker = await build({
    entryPoints: ["src/app/sw.ts"], bundle: true, write: false,
    define: { "process.env.NODE_ENV": '"production"', "self.__SW_MANIFEST": '[{"url":"/~offline","revision":"fixture"}]' },
  })
  let mode = "offline"
  await checkInChrome(t, checkNavigations, (_port, reject) => (req, res, path) => {
    if (path === "/sw.js") {
      res.setHeader("Content-Type", "application/javascript")
      return res.end(worker.outputFiles[0].contents)
    }
    if (path.startsWith("/mode/")) {
      mode = path.slice(6)
      return res.end()
    }
    if (req.method !== "GET" || path.startsWith("/api/")) {
      reject(new Error("unexpected API request or outbox replay"))
      return res.writeHead(403).end()
    }
    res.setHeader("Content-Type", "text/html; charset=utf-8")
    if (path === "/~offline") return res.end("<script>opener.sessionStorage.setItem('privateRead','1')</script>PRIVATE")
    if (path.startsWith("/s/") || path === "/documents/1") {
      if (mode === "offline") return req.socket.destroy()
      if (mode === "slow") return
      return res.end("Online review")
    }
    res.writeHead(404).end()
  })
})

// No Service Worker on first visit. The HTML must be readable before hydration,
// even when just the public reader's own script cannot be loaded.
async function checkFirstLoad() {
  const view = window.open("about:blank", "_blank", "width=375,height=812")
  if (!view) throw new Error("test tab unavailable")
  const read = async navigate => {
    const previous = view.document
    navigate()
    const deadline = Date.now() + 15000
    while (view.document === previous || view.document.readyState !== "complete") {
      if (Date.now() > deadline) throw new Error("review navigation stalled")
      await new Promise(resolve => setTimeout(resolve, 25))
    }
    checkText()
  }
  const checkText = () => {
    const doc = view.document
    const text = [...doc.querySelectorAll("article p")].find(p => p.textContent === "Visible review text")
    if (!text) throw new Error("missing server-rendered review")
    text.scrollIntoView({ block: "center" })
    const { x, y, width, height } = text.getBoundingClientRect()
    if (!text.contains(doc.elementFromPoint(x + width / 2, y + height / 2))) {
      throw new Error("server-rendered review is covered")
    }
    if (doc.querySelector(".app-splash")) throw new Error("public review mounted the startup splash")
  }
  // Wait for the client to respond, then recheck the text. A failure in an
  // auth effect can replace an otherwise readable server-rendered article.
  const checkInteractive = async () => {
    const deadline = Date.now() + 10000
    while (!view.document.querySelector('article button[aria-expanded="true"]')) {
      const toggle = view.document.querySelector('article button[aria-expanded="false"]')
      if (!toggle || Date.now() > deadline) throw new Error("review did not hydrate")
      toggle.click()
      await new Promise(resolve => setTimeout(resolve, 50))
    }
    checkText()
    if (view.document.body.innerText.includes("Private task")) throw new Error("private draft exposed")
  }
  const visit = () => { view.location.href = "/s/ExampleShareToken1234567" }
  const reload = () => view.location.reload()
  await read(visit)
  if (view.navigator.serviceWorker.controller) throw new Error("expected an uncontrolled visit")
  await read(reload)
  await checkInteractive()

  // CI also runs this with no Supabase settings. A private draft must
  // not replace the public article after auth effects run.
  for (const fields of [{}, { ownerId: "fixture-owner", epoch: "" }]) {
    const draft = JSON.stringify({ ...fields, projectId: "12", title: "Private task" })
    for (const navigate of [visit, reload]) {
      view.sessionStorage.setItem("renote.task.create-draft", draft)
      try {
        await read(navigate)
        await checkInteractive()
      } catch (error) {
        throw new Error(`${fields.ownerId ? "owned" : "legacy"} task draft on ${navigate.name}: ${error.message}`)
      }
    }
  }
  view.close()
}

async function checkUnavailableLinks() {
  const view = window.open("about:blank", "_blank", "width=375,height=812")
  if (!view) throw new Error("test tab unavailable")
  const waitFor = async (ready, message) => {
    const deadline = Date.now() + 10000
    while (!ready()) {
      if (Date.now() >= deadline) throw new Error(message)
      await new Promise(resolve => setTimeout(resolve, 25))
    }
  }
  const visible = (selector, text) => {
    const element = view.document.querySelector(selector)
    return element?.textContent === text && element.checkVisibility({ opacityProperty: true, visibilityProperty: true })
  }
  // The same anonymous 404 must offer a way home without revealing the reason.
  for (const state of ["invalid", "revoked", "expired", "protected"]) {
    const slug = state === "invalid" ? state : state.padEnd(24, "0")
    const previous = view.document
    view.location.href = "/s/" + slug
    await waitFor(() => view.document !== previous && view.document.readyState === "complete", "share navigation stalled")
    const doc = view.document
    const home = doc.querySelector('main a[href="/"]')
    if (!home || home.textContent !== "ホームへ") throw Error("missing home link")
    if (doc.querySelector("main").innerText.replace(/\s/g, "") !== "このリンクは使えないか、期限が切れていますホームへ") {
      throw Error("unexpected share information")
    }
    const rect = home.getBoundingClientRect()
    if (rect.height < 44 || rect.width < 44 || rect.x < 0 || rect.right > view.innerWidth) throw Error("home link size")
    // Next can keep the same document (and its original document.referrer).
    // Check the outgoing Referer at the server instead.
    home.click()
    await waitFor(() => view.location.href === location.origin + "/" &&
      visible("main h1", "つくる日々に、余白を。") &&
      visible('main a[href="/login"]', "ログイン"), "home heading or login link missing")
  }
  view.close()
}

test("a first visit survives a script failure and task drafts do not break the public reader", { timeout: 45000 }, async t => {
  // Locate the actual production chunk without depending on its build hash.
  const chunks = ".next/static/chunks"
  const scripts = []
  for (const name of await readdir(chunks)) {
    if (name.endsWith(".js") && (await readFile(join(chunks, name), "utf8")).includes('"PublicReviewPage"')) {
      scripts.push("/_next/static/chunks/" + name)
    }
  }
  assert.equal(scripts.length, 1, "expected one review client chunk")
  const { visits } = await checkReviewPages(t, checkFirstLoad, scripts[0])
  assert.deepEqual(visits.map(visit => visit.status), [200, 200, 200, 200, 200, 200])
  const [first, ...retries] = visits[0].chunks
  assert.equal(first, 503, "first script request")
  for (const status of retries) assert.equal(status, 200, "first visit retry")
  assert.ok(visits[1].chunks.length > 0, "missing script request on reload")
  for (const status of visits[1].chunks) assert.equal(status, 200, "reload")
})

test("unavailable share links return to the real home without a referrer", { timeout: 45000 }, async t => {
  const { visits, missingReads, homeVisits } = await checkReviewPages(t, checkUnavailableLinks)
  assert.deepEqual(visits.map(visit => visit.status), [404, 404, 404, 404])
  assert.deepEqual(missingReads, ["revoked", "expired", "protected"])
  assert.deepEqual([...homeVisits], [1, 2, 3, 4], "expected a home request after each 404")
})

async function checkReviewPages(t, checkPage, failedScript) {
  const visits = []
  const homeVisits = new Set()
  const unavailable = new Map(["revoked", "expired", "protected"].map(state =>
    ["/api/v1/public/shares/" + state.padEnd(24, "0"), state]))
  const missingReads = []
  await checkInChrome(t, checkPage, async (port, reject) => {
    // Keep the server-side read local even when a build has an API origin inlined.
    const original = process.env.NEXT_PUBLIC_WORKERS_API_URL
    process.env.NEXT_PUBLIC_WORKERS_API_URL = "http://127.0.0.1:" + port
    t.after(() => {
      if (original === undefined) delete process.env.NEXT_PUBLIC_WORKERS_API_URL
      else process.env.NEXT_PUBLIC_WORKERS_API_URL = original
    })
    t.mock.method(globalThis, "fetch", async input => {
      const url = new URL(input instanceof Request ? input.url : input)
      if (unavailable.has(url.pathname)) {
        missingReads.push(unavailable.get(url.pathname))
        return new Response(null, { status: 404 })
      }
      if (url.pathname !== "/api/v1/public/shares/ExampleShareToken1234567") {
        throw new Error("unexpected server request")
      }
      return Response.json({
        title: "Review", body: "Visible review text", author: { display_name: "Author" },
        updated_at: "2026-12-01T00:00:00Z", allow_comments: false, expires_at: null, comments: [],
      })
    })
    const handle = await nextHandler(port)
    return (req, res, path) => {
      if (path === "/") {
        if (req.headers.referer) reject(Error("share referrer sent to home"))
        homeVisits.add(visits.length)
      }
      // A real worker may claim the page partway through the first navigation.
      if (path === "/serwist/sw.js") {
        res.writeHead(200, { "Content-Type": "application/javascript", "Service-Worker-Allowed": "/" })
        return res.end()
      }
      // The browser can request a chunk while the HTML is still streaming.
      // Associate both responses with the visit when their requests start.
      if (path.startsWith("/s/")) {
        const visit = { status: null, chunks: [] }
        visits.push(visit)
        res.once("finish", () => { visit.status = res.statusCode })
      }
      if (path === failedScript) {
        const visit = visits.at(-1)
        // A preload and its retry may overlap. Reserve the slot before sending
        // the response so only the first request fails, regardless of finish order.
        const index = visit.chunks.push(null) - 1
        res.once("finish", () => { visit.chunks[index] = res.statusCode })
        if (visits.length === 1 && index === 0) return res.writeHead(503).end()
      }
      return handle(req, res)
    }
  })
  return { visits, missingReads, homeVisits }
}

async function checkShareCapture() {
  const check = (ok, reason) => { if (!ok) throw Error(reason) }
  const wait = async ready => {
    const end = Date.now() + 9000
    while (!ready()) {
      check(Date.now() < end, "share navigation timed out")
      await new Promise(resolve => setTimeout(resolve, 30))
    }
  }
  const view = window.open("about:blank", "share-test")
  const post = async (owner, body, rejection) => {
    if (owner) localStorage.setItem("renote.share.owner", owner)
    else localStorage.removeItem("renote.share.owner")
    const form = document.createElement("form")
    Object.assign(form, { method: "post", target: "share-test", action: "/share/receive" })
    if (rejection === 415) form.enctype = "text/plain"
    const input = document.createElement("input")
    Object.assign(input, { name: "text", value: body })
    form.append(input)
    document.documentElement.append(form)
    const old = view.document
    form.submit()
    form.remove()
    if (rejection) {
      await wait(() => view.document !== old && view.document.readyState === "complete")
      const link = view.document.querySelector('a[href="/share"]')
      check(link && view.location.href === location.origin + "/share/receive", "missing recovery on " + rejection)
      check(!view.document.body.innerText.includes("private-example"), "reflected share")
      check(link.getBoundingClientRect().height >= 44, "small recovery link")
      link.click()
    }
    await wait(() => view.document !== old && view.location.pathname === "/share" && view.document.readyState === "complete")
    check(view.location.href === location.origin + "/share", "share URL contained data")
    const pending = JSON.parse(view.sessionStorage.getItem("renote.share.pending"))
    if (owner) {
      check(pending?.owner === owner && new URLSearchParams(pending.body).get("text") === body, "wrong handoff")
      check(!view.document.body.innerText.includes(body), "content in shell")
    } else check(!pending, "ownerless handoff")
  }
  const recover = async () => {
    await post(null, "private-example" + "文".repeat(18300), 413)
    await post(null, "private-example", 415)
  }
  await recover()
  await post(null, "no-owner")
  await post("a", "before worker")
  await navigator.serviceWorker.register("/sw.js")
  await navigator.serviceWorker.ready
  await wait(() => navigator.serviceWorker.controller)
  await post("a", "worker online")
  await fetch("/offline", { method: "POST" })
  view.sessionStorage.removeItem("renote.share.pending")
  await recover()
  await post("a", "worker offline")
  view.close()
}

test("share POST stays tab-local with or without a worker and reuses the offline shell", {timeout:45000}, async t => {
  const worker = await build({
    entryPoints: ["src/app/sw.ts"], bundle: true, write: false,
    define: { "process.env.NODE_ENV": '"production"', "self.__SW_MANIFEST": '[{"url":"/~offline","revision":"fixture"}]' },
  })
  const responses = []
  let offline = false
  await checkInChrome(t, checkShareCapture, async (port, reject) => {
    const handle = await nextHandler(port)
    return (req, res, path) => {
      if (req.url.includes("?")) return reject(Error("unexpected navigation query"))
      if (path === "/sw.js") {
        res.setHeader("Content-Type", "application/javascript")
        return res.end(worker.outputFiles[0].contents)
      }
      if (path === "/offline") { offline = true; return res.end() }
      if (offline) return req.socket.destroy()
      if (path === "/share/receive" && req.method === "POST") {
        res.on("finish", () => responses.push([res.statusCode, res.getHeader("Referrer-Policy")]))
        return handle(req, res)
      }
      res.setHeader("Content-Type", "text/html; charset=utf-8")
      if (path === "/share" || path === "/~offline") return res.end("<body>shell</body>")
      res.writeHead(404).end()
    }
  })
  // Only the pre-registration navigations reach Next. Verify its final headers, including config overrides.
  assert.deepEqual(responses, [413, 415, 200, 200].map(status => [status, "no-referrer"]))
})
