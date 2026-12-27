import assert from "node:assert/strict"
import { test } from "node:test"
import { Window } from "happy-dom"
import { createPin, matchesPin, validPin } from "./pin.ts"
import { failedAttempt, lockablePath, minutes, needsLock } from "./policy.ts"
import { checkPin, clearAppLock, disableLock, enableLock, lockKey, readLock, updateLock } from "./store.ts"
import { verifiedDevice } from "./biometric.ts"
import { handleLockKey } from "./keyboard.ts"
import { observeLock, pinConfigured, type LockView } from "./session.ts"

const win = new Window()
Object.assign(globalThis, { window: win, document: win.document, Event: win.Event, CustomEvent: win.CustomEvent })
const storage = win.localStorage
const value = "091728"

test("PIN accepts only four to six ASCII digits, including leading zeroes", async () => {
  for (const pin of ["0000", "01234", value]) assert.equal(validPin(pin), true)
  for (const pin of ["", "123", "1234567", "１２３４", "123a", " 1234", "1234\n"]) {
    assert.equal(validPin(pin), false)
    await assert.rejects(createPin(pin))
  }
  const a = await createPin(value)
  const b = await createPin(value)
  assert.notEqual(a.salt, b.salt)
  assert.notEqual(a.hash, b.hash)
  assert.equal(atob(a.salt).length, 16)
  assert.equal(atob(a.hash).length, 32)
  assert.equal(a.iterations, 600_000)
  assert.equal(await matchesPin(value, a), true)
  assert.equal(await matchesPin("091729", a), false)
})

test("private routes include the offline library, never public readers or invite links", () => {
  for (const path of ["/dashboard", "/settings/security", "/memos", "/posts/new", "/~offline"]) assert.ok(lockablePath(path))
  for (const path of ["/", "/login", "/auth/callback", "/oauth/authorize", "/rejoin", "/e/demo", "/posts",
    "/p/story", "/u/example", "/privacy", "/terms", "/contact", "/invite", "/project-invites/demo",
    "/channel-invites/demo", "/calendar-list-invites/demo"]) assert.equal(lockablePath(path), false)
})

test("fresh boot, visibility return boundary and backoff are inclusive", () => {
  for (const delay of minutes) {
    const threshold = delay * 60_000
    assert.ok(needsLock(delay, null, 0))
    if (delay) assert.equal(needsLock(delay, 0, threshold - 1), false)
    assert.ok(needsLock(delay, 0, threshold))
  }
  for (const [index, seconds] of [30, 60, 120, 240, 480, 900, 900].entries()) {
    assert.equal(failedAttempt(index * 5 + 3, 1).until, 0)
    assert.equal(failedAttempt(index * 5 + 4, 1).until, seconds * 1000 + 1)
  }
})

test("lockout survives reload and applies even to correct guesses during the wait", async () => {
  const owner = "attempts"
  await enableLock(owner, value)
  const { salt, delay } = readLock(owner)!
  assert.equal(delay, 5)
  assert.equal(storage.getItem(lockKey(owner))!.includes(value), false)
  for (let i = 0; i < 5; i++) assert.equal(await checkPin(owner, salt, "111111"), false)
  const saved = readLock(owner)!
  assert.equal(saved.failures, 5)
  assert.ok(saved.until > Date.now())
  assert.equal(await checkPin(owner, salt, value), false)
  assert.deepEqual(readLock(owner), saved)
  storage.setItem(lockKey(owner), JSON.stringify({ ...saved, until: Date.now() - 1 }))
  assert.equal(await checkPin(owner, salt, value), true)
  assert.equal(readLock(owner)?.failures, 0)
  assert.equal(readLock(owner)?.until, 0)
  disableLock(owner, salt)
  assert.equal(readLock(owner), null)
})

test("a second PIN lockout survives reopening and ends at the exact deadline for this account", async t => {
  let now = Date.now()
  t.mock.method(Date, "now", () => now)
  const owner = "locked-account"
  const other = "unaffected-account"
  t.after(() => { clearAppLock(owner); clearAppLock(other) })
  await enableLock(owner, value)
  await enableLock(other, value)
  const { salt } = readLock(owner)!
  for (const [count, wait] of [[5, 30_000], [10, 60_000]]) {
    for (let i = 0; i < 5; i++) assert.equal(await checkPin(owner, salt, "111111"), false)
    const saved = readLock(owner)!
    assert.equal(saved.failures, count)
    assert.equal(saved.until, now + wait)
    now = saved.until - 1
    let view: LockView
    const stop = observeLock(owner, next => { view = next })
    try {
      assert.equal(view!.locked, true)
      assert.equal(view!.lock?.until, saved.until)
      assert.equal(await checkPin(owner, salt, value), false)
      assert.equal(await checkPin(other, readLock(other)!.salt, value), true)
      assert.deepEqual(readLock(owner), saved)
    } finally { stop() }
    now++
  }
  assert.equal(await checkPin(owner, salt, value), true)
  assert.equal(readLock(owner)?.failures, 0)
  assert.equal(readLock(owner)?.until, 0)
})

test("memory-only unlock, pageshow, account isolation, PIN rotation and sign-out cleanup", async t => {
  const owner = "first"
  const other = "second"
  let view: LockView
  let stop = observeLock(owner, v => { view = v })
  t.after(() => stop())
  assert.equal(view!.locked, false)
  await enableLock(owner, value)
  pinConfigured(owner)
  assert.equal(view!.locked, false)
  assert.equal(readLock(other), null)
  const salt = readLock(owner)!.salt
  updateLock(owner, salt, { delay: 0 })
  updateLock(owner, salt, { credential: "sample-id" })
  const next = await createPin("2356")
  updateLock(owner, salt, next)
  pinConfigured(owner)
  assert.equal(readLock(owner)?.credential, "sample-id")
  win.dispatchEvent(new win.Event("pagehide"))
  win.dispatchEvent(new win.Event("pageshow"))
  assert.equal(view!.locked, true)
  view!.unlock()
  assert.equal(view!.locked, false)
  const late = view!.unlock
  stop()
  stop = observeLock(owner, v => { view = v })
  late()
  assert.equal(view!.locked, true)
  view!.unlock()
  await enableLock(other, "12345")
  stop()
  stop = observeLock(other, v => { view = v })
  assert.equal(view!.locked, true)
  clearAppLock(other)
  assert.equal(view!.lock, null)
  assert.equal(readLock(other), null)
  assert.ok(readLock(owner))
  const pending = checkPin(owner, next.salt, "2356")
  storage.setItem("unrelated", "saved")
  clearAppLock(null)
  await assert.rejects(pending)
  assert.equal(readLock(owner), null)
  assert.equal(storage.getItem("unrelated"), "saved")
})

test("two open tabs share unlock and automatic relock without storing the unlocked state", async t => {
  const owner = "tabs"
  await enableLock(owner, value)
  updateLock(owner, readLock(owner)!.salt, { delay: 0 })
  const stored = storage.getItem(lockKey(owner))
  let first: LockView
  const second = Promise.withResolvers<void>()
  const relocked = Promise.withResolvers<void>()
  let unlocked = false
  t.after(observeLock(owner, v => { first = v }))
  t.after(observeLock(owner, v => {
    if (!v.locked) { unlocked = true; second.resolve() }
    else if (unlocked) relocked.resolve()
  }))
  first!.unlock()
  await second.promise
  assert.equal(storage.getItem(lockKey(owner)), stored)
  win.dispatchEvent(new win.Event("pagehide"))
  win.dispatchEvent(new win.Event("pageshow"))
  await relocked.promise
  assert.equal(first!.locked, true)
})

test("local authenticator must match the credential and assert user verification", () => {
  const id = new Uint8Array([1, 2]).buffer
  const bytes = new Uint8Array(37)
  bytes[32] = 1
  assert.equal(verifiedDevice("AQI=", id, bytes.buffer), false)
  bytes[32] |= 4
  assert.equal(verifiedDevice("AQI=", id, bytes.buffer), true)
  assert.equal(verifiedDevice("AQM=", id, bytes.buffer), false)
  assert.equal(verifiedDevice("AQI=", id, bytes.slice(0, 33).buffer), false)
})

test("storage fallback handles other tabs for this owner only and does not restore unlock on reload", async t => {
  const original = globalThis.BroadcastChannel
  Object.defineProperty(globalThis, "BroadcastChannel", { value: undefined, configurable: true })
  t.after(() => Object.defineProperty(globalThis, "BroadcastChannel", { value: original, configurable: true }))
  const owner = "fallback"
  await enableLock(owner, value)
  let view: LockView
  t.after(observeLock(owner, v => { view = v }))
  const pulse = (key: string) => win.dispatchEvent(new win.StorageEvent("storage", { key, newValue: "1" }))
  pulse("renote:app-lock-signal:another:unlock")
  assert.equal(view!.locked, true)
  pulse("renote:app-lock-signal:fallback:unlock")
  assert.equal(view!.locked, false)
  const prior = view!
  pulse("renote:app-lock-signal:fallback:lock")
  prior.unlock()
  assert.equal(view!.locked, true)
  view!.unlock()
  assert.equal(storage.getItem("renote:app-lock-signal:fallback:unlock"), null)
})

test("a damaged record stays covered and stale PIN checks cannot replace new settings", async t => {
  const owner = "damaged"
  storage.setItem(lockKey(owner), "invalid")
  let view: LockView
  t.after(observeLock(owner, v => { view = v }))
  assert.equal(view!.locked, true)
  assert.equal(view!.lock, null)
  clearAppLock(owner)
  assert.equal(view!.locked, false)
  await enableLock(owner, value)
  const old = readLock(owner)!.salt
  updateLock(owner, old, await createPin("5621"))
  await assert.rejects(checkPin(owner, old, value))
  assert.throws(() => disableLock(owner, old))
  assert.ok(readLock(owner))
})

test("returning to a locked tab revokes unfinished authentication", async t => {
  const owner = "desktop"
  await enableLock(owner, value)
  let view: LockView
  t.after(observeLock(owner, v => { view = v }))
  const pending = view!
  win.dispatchEvent(new win.Event("pagehide"))
  win.dispatchEvent(new win.Event("pageshow"))
  assert.notEqual(view!.attempt, pending.attempt)
  pending.unlock()
  assert.equal(view!.locked, true)
  const current = view!
  assert.ok(await checkPin(owner, current.lock!.salt, value))
  current.unlock()
  assert.equal(view!.locked, false)
})

test("desktop shortcuts cannot type PIN digits or reach background window handlers", t => {
  const input: string[] = []
  let canceled = false
  let reachedShell = false
  const background = () => { reachedShell = true }
  const intercept = (e: KeyboardEvent) => handleLockKey(e, key => input.push(key), () => { canceled = true })
  win.addEventListener("keydown", background)
  win.addEventListener("keydown", intercept, true)
  t.after(() => {
    win.removeEventListener("keydown", background)
    win.removeEventListener("keydown", intercept, true)
  })
  const press = (key: string, options: KeyboardEventInit = {}) => {
    const event = new win.KeyboardEvent("keydown", { key, ...options, bubbles: true, cancelable: true })
    win.document.body.dispatchEvent(event)
    return event.defaultPrevented
  }
  for (const modifier of ["metaKey", "ctrlKey", "altKey", "shiftKey", "isComposing"]) {
    assert.equal(press("3", { [modifier]: true }), false)
    assert.equal(press("Backspace", { [modifier]: true }), false)
  }
  assert.equal(press("Tab"), false)
  assert.equal(press("Enter"), false)
  press("m", { ctrlKey: true, shiftKey: true })
  assert.equal(press("k", { ctrlKey: true }), true)
  assert.equal(press("K", { metaKey: true }), true)
  assert.equal(press("Escape"), true)
  assert.ok(canceled)
  assert.equal(press("7", { code: "Numpad7" }), true)
  press("7", { repeat: true })
  press("Backspace")
  assert.deepEqual(input, ["7", "Backspace"])
  assert.equal(reachedShell, false)
})
