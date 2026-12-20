export type AdPlacement =
  | "post.top"
  | "post.mid"
  | "post.bottom"
  | "feed.bottom"
  | "profile.top"
  | "profile.bottom"

export type AdSensePlacement = "post.mid" | "post.bottom" | "feed.bottom"
export type AdRolloutStage = "off" | "post.bottom" | "feed.bottom" | "post.mid"

export type AdSensePlacementConfig = {
  clientId: string
  format: "auto" | "horizontal" | "rectangle"
  slotId: string
}

export type AdSenseConfigInput = {
  clientId?: string
  enabledPlacements?: string
  rolloutStage?: string
  slotIds: Partial<Record<AdSensePlacement, string | undefined>>
}

const CLIENT_ID_PATTERN = /^ca-pub-\d{16}$/
const SLOT_ID_PATTERN = /^\d+$/
const ADSENSE_PLACEMENTS: AdSensePlacement[] = ["post.bottom", "feed.bottom", "post.mid"]
const FORMAT_BY_PLACEMENT: Record<AdSensePlacement, AdSensePlacementConfig["format"]> = {
  "feed.bottom": "horizontal",
  "post.bottom": "rectangle",
  "post.mid": "auto",
}
const PLACEMENTS_BY_STAGE: Record<AdRolloutStage, ReadonlySet<AdSensePlacement>> = {
  off: new Set(),
  "post.bottom": new Set(["post.bottom"]),
  "feed.bottom": new Set(["post.bottom", "feed.bottom"]),
  "post.mid": new Set(["post.bottom", "feed.bottom", "post.mid"]),
}

export function parseAdRolloutStage(value: string | undefined): AdRolloutStage {
  if (value === "post.bottom" || value === "feed.bottom" || value === "post.mid") return value
  return "off"
}

export function isPlacementAllowedAtStage(
  placement: AdSensePlacement,
  stage: AdRolloutStage,
) {
  return PLACEMENTS_BY_STAGE[stage].has(placement)
}

function runtimeConfig(): AdSenseConfigInput {
  return {
    clientId: process.env.NEXT_PUBLIC_ADSENSE_CLIENT_ID,
    enabledPlacements: process.env.NEXT_PUBLIC_ADSENSE_ENABLED_PLACEMENTS,
    rolloutStage: process.env.NEXT_PUBLIC_ADSENSE_ROLLOUT_STAGE,
    slotIds: {
      "feed.bottom": process.env.NEXT_PUBLIC_ADSENSE_SLOT_FEED_BOTTOM,
      "post.bottom": process.env.NEXT_PUBLIC_ADSENSE_SLOT_POST_BOTTOM,
      "post.mid": process.env.NEXT_PUBLIC_ADSENSE_SLOT_POST_MID,
    },
  }
}

function enabledPlacementSet(value: string | undefined) {
  return new Set(
    (value ?? "")
      .split(",")
      .map((placement) => placement.trim())
      .filter((placement): placement is AdSensePlacement =>
        ADSENSE_PLACEMENTS.includes(placement as AdSensePlacement),
      ),
  )
}

export function getAdSensePlacementConfig(
  placement: AdPlacement,
  input: AdSenseConfigInput = runtimeConfig(),
): AdSensePlacementConfig | null {
  if (!ADSENSE_PLACEMENTS.includes(placement as AdSensePlacement)) return null

  const supportedPlacement = placement as AdSensePlacement
  const clientId = input.clientId?.trim() ?? ""
  const slotId = input.slotIds[supportedPlacement]?.trim() ?? ""
  const enabledPlacements = enabledPlacementSet(input.enabledPlacements)
  const rolloutStage = parseAdRolloutStage(input.rolloutStage)

  if (!enabledPlacements.has(supportedPlacement)) return null
  if (!isPlacementAllowedAtStage(supportedPlacement, rolloutStage)) return null
  if (!CLIENT_ID_PATTERN.test(clientId) || !SLOT_ID_PATTERN.test(slotId)) return null

  return {
    clientId,
    format: FORMAT_BY_PLACEMENT[supportedPlacement],
    slotId,
  }
}

export function getAdSenseScriptClientId(input: AdSenseConfigInput = runtimeConfig()) {
  return ADSENSE_PLACEMENTS.map((placement) => getAdSensePlacementConfig(placement, input)).find(
    (config) => config !== null,
  )?.clientId ?? null
}

export function adsenseScriptSrc(clientId: string) {
  return `https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=${encodeURIComponent(clientId)}`
}
