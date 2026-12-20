import { isBotStyleNoteEnabled } from "@/lib/launch-flags"

/** Same disclosure for new consent and existing read grants. No extra request or scope. */
export function BotStyleReadDisclosure({ scope }: { scope: string }) {
  if (scope !== "documents:read" || !isBotStyleNoteEnabled()) return null
  return <span className="mt-1 block text-sm leading-6 text-text-secondary">スタイルノート機能が有効なときは、選んだページ・数字の新しい20行と、ほかのBot接続への依頼も含む直近20件のOK／やり直しの一言を読めます。</span>
}
