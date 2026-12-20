import { Suspense } from "react"
import { NotionOAuthCallbackClient } from "@/components/settings/NotionOAuthCallbackClient"

export default function NotionOAuthCallbackPage() {
  return (
    <Suspense
      fallback={
        <main className="mx-auto flex min-h-[40vh] max-w-lg flex-col items-center justify-center px-6 text-center">
          <p className="text-sm text-text-secondary">Notion 接続を完了しています...</p>
        </main>
      }
    >
      <NotionOAuthCallbackClient />
    </Suspense>
  )
}
