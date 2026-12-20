import type { AdConsentAdapter, AdConsentStatus } from "@/lib/ads/request-gate"

type Listener = () => void

export function createAdConsentStore(initialStatus: AdConsentStatus = "pending") {
  let status = initialStatus
  const listeners = new Set<Listener>()

  return {
    getStatus: () => status,
    setStatus(nextStatus: AdConsentStatus) {
      if (status === nextStatus) return
      status = nextStatus
      listeners.forEach((listener) => listener())
    },
    subscribe(listener: Listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  } satisfies AdConsentAdapter & { setStatus(status: AdConsentStatus): void }
}

/** CMP adapters update this store; unresolved consent deliberately remains fail-closed. */
export const adConsentStore = createAdConsentStore()
