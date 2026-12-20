import { botMcpEndpoint } from "./mcp-endpoint.ts"

/** Opens a composer only; sending and OAuth consent remain user actions. */
export function grokConnectPromptUrl(workersUrl: string | undefined): string | null {
  const endpoint = botMcpEndpoint(workersUrl)
  if (!endpoint) return null
  const text = `ReNoteのMCPサーバー ${endpoint} を追加して接続したいです。利用する権限はReNoteの同意画面で選びます。接続後は、指示するまでデータの取得・変更をしないでください。`
  if (text.length > 1000 || /[\r\n\u2028\u2029]/.test(text)) return null
  return `https://cursor.com/grok-bot/link/v1/prompt?text=${encodeURIComponent(text)}`
}
