import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdtemp, rm } from "node:fs/promises"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { build } from "esbuild"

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

test("review links under Service Worker control never open the private offline library", { timeout: 45000 }, async t => {
  // Bundle the real worker and Serwist. Stand in for the private app with a
  // detectable offline shell so any read or replay attempt fails this test.
  const worker = await build({
    entryPoints: ["src/app/sw.ts"], bundle: true, write: false,
    define: { "process.env.NODE_ENV": '"production"', "self.__SW_MANIFEST": '[{"url":"/~offline","revision":"fixture"}]' },
  })
  let mode = "offline"
  const result = Promise.withResolvers()
  const server = createServer((req, res) => {
    const path = new URL(req.url, "http://localhost").pathname
    res.setHeader("Cache-Control", "no-store")
    if (path === "/sw.js") {
      res.setHeader("Content-Type", "application/javascript")
      return res.end(worker.outputFiles[0].contents)
    }
    if (path.startsWith("/mode/")) {
      mode = path.slice(6)
      return res.end()
    }
    if (path === "/result") {
      let text = ""
      req.on("data", chunk => { text += chunk })
      req.on("end", () => { res.end(); result.resolve(text) })
      return
    }
    if (req.method !== "GET" || path.startsWith("/api/")) {
      result.reject(new Error("unexpected API request or outbox replay"))
      return res.writeHead(403).end()
    }
    res.setHeader("Content-Type", "text/html; charset=utf-8")
    if (path === "/") return res.end(`<script>
      const report = body => fetch("/result", {method:"POST", body});
      (${checkNavigations.toString()})().then(() => report("ok"), error => report(error.message))
    </script>`)
    if (path === "/~offline") return res.end("<script>opener.sessionStorage.setItem('privateRead','1')</script>PRIVATE")
    if (path.startsWith("/s/") || path === "/documents/1") {
      if (mode === "offline") return req.socket.destroy()
      if (mode === "slow") return
      return res.end("Online review")
    }
    res.writeHead(404).end()
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  const profile = await mkdtemp(join(tmpdir(), "review-offline-"))
  const chrome = spawn(process.env.CHROME_BIN || "google-chrome", [
    "--headless", "--disable-background-networking", "--disable-popup-blocking", "--no-first-run",
    "--user-data-dir=" + profile, "http://127.0.0.1:" + server.address().port,
  ], { stdio: "ignore" })
  chrome.on("error", result.reject)
  chrome.on("exit", code => result.reject(new Error("Chrome exited: " + code)))
  t.after(async () => {
    server.close()
    server.closeAllConnections()
    if (chrome.kill()) await once(chrome, "exit")
    await rm(profile, { recursive: true, force: true, maxRetries: 3 })
  })
  assert.equal(await result.promise, "ok")
})
