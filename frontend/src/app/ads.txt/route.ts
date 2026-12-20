import { validAdsTxtRecord } from "@/lib/ads/ads-txt"

export function GET() {
  const record = validAdsTxtRecord(process.env.ADS_TXT_RECORD)
  if (!record) return new Response(null, { status: 404 })

  return new Response(`${record}\n`, {
    headers: {
      "Cache-Control": "public, max-age=300",
      "Content-Type": "text/plain; charset=utf-8",
    },
  })
}
