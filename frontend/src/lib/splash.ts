export const APP_SPLASH_STORAGE_KEY = "renote-splash-shown"
export const APP_SPLASH_HOLD_MS = 1_800
export const APP_SPLASH_REDUCED_HOLD_MS = 400
export const APP_SPLASH_FADE_MS = 280

export function shouldSkipAppSplash(storage: Pick<Storage, "getItem"> | null): boolean {
  if (!storage) return false
  try {
    return storage.getItem(APP_SPLASH_STORAGE_KEY) === "1"
  } catch {
    return false
  }
}

export function markAppSplashShown(storage: Pick<Storage, "setItem"> | null) {
  if (!storage) return
  try {
    storage.setItem(APP_SPLASH_STORAGE_KEY, "1")
  } catch {
    // Private mode can reject sessionStorage writes.
  }
}

export function appSplashHoldMs(reducedMotion: boolean) {
  return reducedMotion ? APP_SPLASH_REDUCED_HOLD_MS : APP_SPLASH_HOLD_MS
}

export const APP_SPLASH_SKIP_SCRIPT = `try{if(sessionStorage.getItem(${JSON.stringify(APP_SPLASH_STORAGE_KEY)})==="1")document.documentElement.dataset.splashSkip="1"}catch(e){}`
