"use client"

import { useId, useState } from "react"
import { BOT_BUTTON } from "@/lib/bot/contracts"
import { botMcpEndpoint } from "@/lib/bot/mcp-endpoint"
import { grokConnectPromptUrl } from "@/lib/bot/grok-connect"

export function BotConnectGuide() {
  const titleId = useId()
  const grokHelpId = useId()
  const [copyState, setCopyState] = useState<"idle" | "copying" | "copied" | "error">("idle")
  const endpoint = botMcpEndpoint(process.env.NEXT_PUBLIC_WORKERS_API_URL)
  const grokLink = grokConnectPromptUrl(process.env.NEXT_PUBLIC_WORKERS_API_URL)

  async function copyUrl() {
    if (!endpoint || copyState === "copying") return
    setCopyState("copying")
    try {
      await navigator.clipboard.writeText(endpoint)
      setCopyState("copied")
    } catch {
      setCopyState("error")
    }
  }

  return (
    <section id="bot-connect-guide" aria-labelledby={titleId} className="space-y-4 rounded-xl border border-border-default bg-card p-5">
      <div>
        <h2 id={titleId} className="text-base font-semibold">AIアシスタントと接続</h2>
        <p className="mt-2 text-sm leading-6 text-text-secondary">
          Grok BotやMuseとReNoteを接続できます。利用する権限は、ReNoteの同意画面で選びます。
        </p>
      </div>
      {endpoint ? (
        <>
          {grokLink && (
            <div className="space-y-2">
              <a
                href={grokLink}
                target="_blank"
                rel="noopener noreferrer"
                aria-describedby={grokHelpId}
                className={`${BOT_BUTTON} w-full bg-brand text-brand-foreground hover:bg-brand-hover sm:w-auto`}
              >
                Grok Botで接続
              </a>
              <p id={grokHelpId} className="text-sm leading-6 text-text-secondary">
                別タブでGrok Botを開きます。入力された接続依頼文を確認して送信し、ReNoteでログイン・パスキー認証と接続の承認を行ってください。
              </p>
            </div>
          )}
          <label className="block space-y-2">
            <span className="text-sm font-medium">MCPサーバーURL</span>
            <input
              aria-label="MCPサーバーURL"
              readOnly
              value={endpoint}
              onFocus={event => event.currentTarget.select()}
              className="min-h-11 w-full min-w-0 rounded-lg border border-border-default bg-primary px-3 py-3 font-mono text-base focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
            />
          </label>
          <button
            type="button"
            disabled={copyState === "copying"}
            onClick={() => void copyUrl()}
            className={`${BOT_BUTTON} border border-border-default hover:bg-hover`}
          >
            {copyState === "copying" ? "コピーしています…" : "MCP URLをコピー"}
          </button>
          {copyState === "copied" && <p role="status" className="text-sm leading-6">MCP URLをコピーしました。接続先のアプリに貼り付けてください。</p>}
          {copyState === "error" && <p role="alert" className="text-sm leading-6">コピーできませんでした。上のURLを選択して手動でコピーしてください。</p>}
          <ol className="list-decimal space-y-3 pl-5 text-sm leading-6 text-text-secondary">
            <li>
              <p><span className="font-medium text-text-primary">Grok Bot：</span>上のボタンで開けない・文が入力されない場合は、チャットにURLを貼り付け、「ReNoteと接続したい」と伝えます。</p>
              <p className="mt-1"><span className="font-medium text-text-primary">Muse：</span>チャットにURLを貼り付け、「このMCPサーバーのカスタムコネクターを作成し、読み取り専用で接続したい」と伝えます。</p>
            </li>
            <li>アプリが表示する認証カードやリンクを開き、ReNoteにログインします。</li>
            <li>同意画面で許可する操作を確認し、パスキーで接続を承認します。書き込みは必要な場合だけ選んでください。</li>
          </ol>
          <p className="text-sm leading-6 text-text-secondary">
            ボタンを押しただけ・URLをコピーしただけでは接続されません。認証後は、下の接続一覧で確認できます。認証リンクが開けない場合は、接続先のアプリの案内を確認してください。
          </p>
        </>
      ) : (
        <p role="status" className="text-sm leading-6 text-text-secondary">接続用URLを表示できません。時間をおいて開き直してください。</p>
      )}
      <div className="space-y-2 border-t border-border-default pt-4">
        <p className="text-sm leading-6 text-text-secondary">パスキーが未登録の場合は、先に下の「Bot用パスキー」から登録してください。最初の登録では認証アプリの6桁コードで確認します。</p>
        <a href="#bot-passkey-title" className={`${BOT_BUTTON} border border-border-default hover:bg-hover`}>Bot用パスキーを確認・登録</a>
      </div>
    </section>
  )
}
