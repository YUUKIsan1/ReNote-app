import { apiFetch } from "@/lib/api/client"

export type SocialLinks = Record<"x" | "github" | "website", string>

export interface OnboardingUser {
  display_name: string
  username: string
  avatar_url: string
  notifications_enabled: boolean
  social_links: SocialLinks
}

export interface OnboardingState {
  completed: boolean
  user: OnboardingUser
}

export async function fetchOnboarding(): Promise<OnboardingState> {
  return apiFetch<OnboardingState>("/api/v1/onboarding", { cache: "no-store" })
}

export async function completeOnboarding(input: OnboardingUser): Promise<OnboardingState> {
  return apiFetch<OnboardingState>("/api/v1/onboarding", {
    method: "PATCH",
    body: JSON.stringify({ onboarding: input }),
  })
}
