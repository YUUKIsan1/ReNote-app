import { receiveShare } from "@/lib/share/handoff"

export async function POST(request: Request) {
  return receiveShare(request)
}
