export const PROFILE_UPDATED_EVENT = "renote:profile-updated"

export function notifyProfileUpdated() {
  window.dispatchEvent(new Event(PROFILE_UPDATED_EVENT))
}
