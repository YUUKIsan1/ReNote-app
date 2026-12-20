export type AdSenseRuntimeStatus = "blocked" | "loading" | "ready" | "error"
export type AdSlotRenderState = "hidden" | "placeholder" | "loading" | "ready"

export function resolveAdSlotRenderState({
  adsenseEnabled,
  nodeEnv,
  placementConfigured,
  runtimeStatus,
  slotsEnabled,
  unavailable,
}: {
  adsenseEnabled: boolean
  nodeEnv: string | undefined
  placementConfigured: boolean
  runtimeStatus: AdSenseRuntimeStatus
  slotsEnabled: boolean
  unavailable: boolean
}): AdSlotRenderState {
  if (!slotsEnabled) return "hidden"
  if (!adsenseEnabled) return nodeEnv === "production" ? "hidden" : "placeholder"
  if (!placementConfigured || runtimeStatus === "blocked" || runtimeStatus === "error") {
    return "hidden"
  }
  if (unavailable) return "hidden"
  return runtimeStatus
}

export function isUnfilledAdStatus(status: string | undefined) {
  return status === "unfilled"
}
