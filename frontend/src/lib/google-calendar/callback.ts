import { googleCalendarOAuthCallbackRequest } from "./contracts.ts"

type Exchange = (path: string, init: RequestInit) => Promise<{
  google_calendar_connection?: { connected: boolean }
}>

function backToCalendar(reason?: "cancelled" | "invalid" | "failed" | "session") {
  const query = reason ? `?google_calendar=${reason}` : ""
  return new Response(null, {
    status: 303,
    headers: {
      Location: `/settings/calendar${query}#google-calendar`,
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
    },
  })
}

export async function handleGoogleCalendarCallback(request: Request, exchange: Exchange) {
  // Next.js also dispatches HEAD to GET. Only an actual GET may consume the code.
  if (request.method !== "GET") return new Response(null, { status: 405, headers: { Allow: "GET" } })
  const params = new URL(request.url).searchParams
  if (params.get("error") === "access_denied") return backToCalendar("cancelled")
  const codes = params.getAll("code")
  const states = params.getAll("state")
  if (params.has("error") || codes.length !== 1 || states.length !== 1 || !codes[0].trim() || !states[0].trim()) {
    return backToCalendar("invalid")
  }

  const { path, init } = googleCalendarOAuthCallbackRequest(codes[0], states[0])
  try {
    const result = await exchange(path, {
      ...init, cache: "no-store", redirect: "error", signal: AbortSignal.timeout(25_000),
    })
    if (result.google_calendar_connection?.connected === true) return backToCalendar()
  } catch (error) {
    // A network failure may happen after Google consumed the code. Never replay it.
    if (error instanceof Error && "status" in error) {
      if (error.status === 401) return backToCalendar("session")
      if (error.status === 422) return backToCalendar("invalid")
    }
  }
  return backToCalendar("failed")
}
