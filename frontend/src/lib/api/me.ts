import type { HeaderProfile, MeUser } from "@/types/me"
import { apiFetch } from "@/lib/api/client"

let headerProfileRequest: Promise<HeaderProfile> | null = null
let headerProfileGeneration = 0
let meProfileRequest: Promise<MeUser> | null = null

function fetchProfile<T>(path: string): Promise<T> {
  return apiFetch<{ user: T }>(path, { cache: "no-store" }).then((data) => data.user)
}

export async function fetchMeProfile(): Promise<MeUser> {
  if (!meProfileRequest) {
    meProfileRequest = fetchProfile<MeUser>("/api/v1/me?profile=1")
      .finally(() => {
        meProfileRequest = null
      })
  }

  return meProfileRequest
}

export async function fetchHeaderProfile(options: { refresh?: boolean } = {}): Promise<HeaderProfile> {
  if (options.refresh) {
    headerProfileGeneration += 1
    headerProfileRequest = null
  }

  if (!headerProfileRequest) {
    const generation = headerProfileGeneration
    headerProfileRequest = fetchProfile<HeaderProfile>("/api/v1/me?lite=1")
      .finally(() => {
        if (generation === headerProfileGeneration) {
          headerProfileRequest = null
        }
      })
  }

  return headerProfileRequest
}

export async function updateMe(input: {
  display_name: string
  username: string
  bio: string
  pilot_statement: string
  avatar_url: string
  notifications_enabled: boolean
  social_links: Record<"x" | "github" | "website", string>
}): Promise<MeUser> {
  const data = await apiFetch<{ user: MeUser }>("/api/v1/me", {
    method: "PATCH",
    body: JSON.stringify({ user: input }),
  })

  return data.user
}

export async function deleteAccount() {
  await apiFetch<void>("/api/v1/account", {
    method: "DELETE",
    body: JSON.stringify({ confirmation: "退会" }),
  })
}

export async function rejoinAccount() {
  await apiFetch<void>("/api/v1/account/rejoin", { method: "POST" })
}
