import { createSupabaseServerClient } from "@/lib/supabase/server"
import { resolveConfiguredApiBaseUrl } from "@/lib/api/api-routing"

export class ServerApiException extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message)
  }
}

export async function serverApiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const supabase = await createSupabaseServerClient()
  const { data: claims } = await supabase.auth.getClaims()
  const {
    data: { session },
  } = await supabase.auth.getSession()

  if (!claims?.claims || !session) {
    throw new ServerApiException(401, "認証が必要です")
  }

  const headers = new Headers(init?.headers)
  if (!headers.has("Content-Type") && init?.body) {
    headers.set("Content-Type", "application/json")
  }
  headers.set("Authorization", `Bearer ${session.access_token}`)

  const apiBaseUrl = resolveConfiguredApiBaseUrl(path, init)
  const response = await fetch(`${apiBaseUrl}${path}`, {
    ...init,
    headers,
  })

  if (!response.ok) {
    const body = await response.json().catch(() => ({
      error: { message: response.statusText },
    }))
    throw new ServerApiException(response.status, body.error?.message ?? response.statusText)
  }

  if (response.status === 204) return undefined as T
  return response.json() as Promise<T>
}
