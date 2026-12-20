"use client"
import { useState, useSyncExternalStore } from "react"
import { passkeysSupported } from "@/lib/bot/passkeys"
import { BOT_BUTTON } from "@/lib/bot/contracts"
const subscribe = () => () => {}
export function usePasskeySupport() {
  return useSyncExternalStore(subscribe, passkeysSupported, () => false)
}
export function PasskeyBrowserHelp({ path }: { path: string }) {
  const [notice, setNotice] = useState<string | null>(null)
  return (
    <div className="space-y-3 rounded-lg border border-border-default p-4">
      <p className="text-sm leading-6">
        このブラウザーではパスキーを利用できません。SafariやChromeなど、対応ブラウザーでこのページを開き直してください。
      </p>
      <button
        type="button"
        className={`${BOT_BUTTON} border border-border-default hover:bg-hover`}
        onClick={() => {
          void (async () => {
            try {
              const url = new URL(path, window.location.origin)
              if (
                url.origin !== window.location.origin ||
                !navigator.clipboard?.writeText
              )
                throw new Error("Unavailable")
              await navigator.clipboard.writeText(url.href)
              setNotice(
                "ページのURLをコピーしました。対応ブラウザーに貼り付けてください。",
              )
            } catch {
              setNotice(
                "URLをコピーできませんでした。ブラウザーの共有メニューから開き直してください。",
              )
            }
          })()
        }}
      >
        このページのURLをコピー
      </button>
      {notice && (
        <p role="status" className="text-sm leading-6 text-text-secondary">
          {notice}
        </p>
      )}
    </div>
  )
}
