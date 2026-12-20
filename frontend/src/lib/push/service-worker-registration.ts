import { withTimeout } from "../async/with-timeout.ts"

// The Serwist service worker owns scope "/" and carries the push handlers.
export const PUSH_SERVICE_WORKER_SCOPE = "/"
const SW_READY_TIMEOUT_MS = 10_000

/**
 * Returns the registration that carries the push handlers once it has an
 * active worker. A registration can exist while its worker is still
 * installing (e.g. the first-visit precache is in flight); subscribing
 * against a registration without an active worker fails, so in that case we
 * wait on serviceWorker.ready instead of re-registering "/sw.js". Bounded so
 * a hung SW cannot stall the UI.
 */
export async function pushServiceWorkerRegistration(
  timeoutMs = SW_READY_TIMEOUT_MS,
): Promise<ServiceWorkerRegistration> {
  const existing = await navigator.serviceWorker.getRegistration(PUSH_SERVICE_WORKER_SCOPE)
  if (existing?.active) return existing
  return withTimeout(
    navigator.serviceWorker.ready,
    timeoutMs,
    "Service Worker の有効化がタイムアウトしました",
  )
}
