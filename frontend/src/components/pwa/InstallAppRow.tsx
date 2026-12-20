"use client"

import { useState } from "react"
import { ChevronRight, Share, PlusSquare } from "lucide-react"
import { Drawer } from "@heroui/react/drawer"
import { useInstallPrompt } from "@/lib/pwa/use-install-prompt"

export function InstallAppRow() {
  const { mode, promptInstall } = useInstallPrompt()
  const [guideOpen, setGuideOpen] = useState(false)

  if (mode === "installed" || mode === "unsupported") return null

  return (
    <>
      <button
        type="button"
        onClick={() => {
          if (mode === "prompt") void promptInstall()
          if (mode === "ios-guide" || mode === "in-app-browser") setGuideOpen(true)
        }}
        className="flex w-full items-center gap-3 rounded-xl border border-border-default bg-card px-4 py-4 text-left transition-colors hover:bg-hover"
      >
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-bold text-text-primary">
            アプリとして使う
          </span>
          <span className="mt-1 block text-xs text-text-muted">
            {mode === "prompt" && "ホーム画面に追加してアプリのように使えます"}
            {mode === "ios-guide" && "ホーム画面に追加する手順を見る"}
            {mode === "in-app-browser" && "Safari / Chrome で開いて追加できます"}
          </span>
        </span>
        <ChevronRight aria-hidden className="h-4 w-4 text-text-muted" />
      </button>

      <Drawer isOpen={guideOpen} onOpenChange={setGuideOpen}>
        <Drawer.Backdrop variant="blur">
          <Drawer.Content placement="bottom">
            <Drawer.Dialog className="border-t border-border-default bg-overlay pb-[max(1rem,env(safe-area-inset-bottom))] text-overlay-foreground shadow-2xl">
              <Drawer.Handle />
              <Drawer.CloseTrigger aria-label="閉じる" />
              <Drawer.Header className="px-5 pb-3 pt-2">
                <Drawer.Heading className="text-lg font-semibold tracking-[-0.02em]">
                  {mode === "in-app-browser" ? "ブラウザで開く" : "ホーム画面に追加"}
                </Drawer.Heading>
              </Drawer.Header>
              <Drawer.Body className="space-y-3 px-5 pb-2 text-sm leading-6 text-text-secondary">
                {mode === "in-app-browser" ? (
                  <p>
                    このアプリ内ブラウザからはホーム画面に追加できません。Safari
                    または Chrome で開いてください。
                  </p>
                ) : (
                  <ol className="list-decimal space-y-2 pl-5">
                    <li>
                      共有ボタン（
                      <Share aria-hidden className="inline h-4 w-4 align-[-2px]" />
                      ）をタップ
                    </li>
                    <li>
                      「ホーム画面に追加」（
                      <PlusSquare aria-hidden className="inline h-4 w-4 align-[-2px]" />
                      ）をタップ
                    </li>
                    <li>「Webアプリとして開く」をオンにして「追加」</li>
                  </ol>
                )}
                <p className="rounded-lg bg-card px-3 py-2 text-xs leading-5 text-text-muted">
                  追加したアプリでは、もう一度ログインが必要です。
                </p>
              </Drawer.Body>
            </Drawer.Dialog>
          </Drawer.Content>
        </Drawer.Backdrop>
      </Drawer>
    </>
  )
}
