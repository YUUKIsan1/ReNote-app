import { ShareTargetClient } from "@/components/share/ShareTargetClient"

// Shared content is read only in the browser; HTML/RSC always contain an empty shell.
export default function SharePage() {
  return <ShareTargetClient />
}
