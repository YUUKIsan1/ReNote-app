import assert from "node:assert/strict"
import { describe, it } from "node:test"
import {
  APP_SPLASH_HOLD_MS,
  APP_SPLASH_REDUCED_HOLD_MS,
  APP_SPLASH_SKIP_SCRIPT,
  APP_SPLASH_STORAGE_KEY,
  appSplashHoldMs,
  markAppSplashShown,
  shouldSkipAppSplash,
} from "./splash.ts"

describe("app splash", () => {
  it("plays on the first visit and skips later visits in the same session", () => {
    const storage = new Map<string, string>()
    const adapter = {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => {
        storage.set(key, value)
      },
    }

    assert.equal(shouldSkipAppSplash(adapter), false)
    markAppSplashShown(adapter)
    assert.equal(storage.get(APP_SPLASH_STORAGE_KEY), "1")
    assert.equal(shouldSkipAppSplash(adapter), true)
  })

  it("shortens the hold when motion is reduced", () => {
    assert.equal(appSplashHoldMs(false), APP_SPLASH_HOLD_MS)
    assert.equal(appSplashHoldMs(true), APP_SPLASH_REDUCED_HOLD_MS)
  })

  it("emits a skip script that reads the session key", () => {
    assert.match(APP_SPLASH_SKIP_SCRIPT, /renote-splash-shown/)
    assert.match(APP_SPLASH_SKIP_SCRIPT, /splashSkip/)
  })
})
