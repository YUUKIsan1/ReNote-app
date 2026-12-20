import { isAdSenseEnabled, isAdSlotsEnabled } from "@/lib/launch-flags"
import { isPublicAdSurfacePath } from "@/lib/public-routes"
import { canRequestPublicAd, type AdConsentStatus } from "@/lib/ads/request-gate"

/** The only boundary future AdSense units may use before loading or requesting ads. */
export function canRequestAdForPath({
  consentStatus,
  pathname,
  placementConfigured,
}: {
  consentStatus: AdConsentStatus
  pathname: string
  placementConfigured: boolean
}) {
  return canRequestPublicAd({
    adsenseEnabled: isAdSenseEnabled(),
    consentStatus,
    isPublicAdSurface: isPublicAdSurfacePath(pathname),
    placementConfigured,
    slotsEnabled: isAdSlotsEnabled(),
  })
}
