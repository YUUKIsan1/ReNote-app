export type AdConsentStatus = "pending" | "granted" | "denied" | "not-required"

export interface AdConsentAdapter {
  getStatus(): AdConsentStatus
  subscribe(listener: () => void): () => void
}

export function canRequestPublicAd({
  adsenseEnabled,
  consentStatus,
  isPublicAdSurface,
  placementConfigured,
  slotsEnabled,
}: {
  adsenseEnabled: boolean
  consentStatus: AdConsentStatus
  isPublicAdSurface: boolean
  placementConfigured: boolean
  slotsEnabled: boolean
}) {
  const consentAllowsRequest = consentStatus === "granted" || consentStatus === "not-required"

  return (
    slotsEnabled &&
    adsenseEnabled &&
    isPublicAdSurface &&
    placementConfigured &&
    consentAllowsRequest
  )
}
