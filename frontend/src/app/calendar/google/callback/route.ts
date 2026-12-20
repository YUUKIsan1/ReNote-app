import { serverApiFetch } from "@/lib/api/server"
import { handleGoogleCalendarCallback } from "@/lib/google-calendar/callback"

export function GET(request: Request) {
  return handleGoogleCalendarCallback(request, serverApiFetch)
}
