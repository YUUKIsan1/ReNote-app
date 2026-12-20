import { RejoinPanel } from "@/components/auth/RejoinPanel"
import { getSafeRedirectPath } from "@/lib/auth/redirects"

export default async function RejoinPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string | string[] }>
}) {
  const params = await searchParams
  const nextParam = Array.isArray(params.next) ? params.next[0] : params.next
  const nextPath = getSafeRedirectPath(nextParam)

  return (
    <main className="relative flex min-h-screen flex-col items-center justify-center overflow-hidden bg-primary px-6 py-10 text-text-primary">
      <div aria-hidden className="app-canvas-grid pointer-events-none absolute inset-0" />
      <div
        aria-hidden
        className="pointer-events-none absolute -top-40 left-1/2 h-80 w-[42rem] -translate-x-1/2 rounded-full bg-brand/10 blur-3xl"
      />

      <div className="relative z-10 w-full max-w-[420px]">
        <div className="app-surface rounded-2xl p-6 sm:p-8">
          <header>
            <h1 className="text-2xl font-light text-text-primary">
              アカウントを作り直してください
            </h1>
            <p className="mt-2 text-sm leading-6 text-text-secondary">
              このメールアドレスのアカウントは退会済みです。以前のデータは削除されています。
              もう一度始める場合は、新しいアカウントを作成してください。
            </p>
          </header>

          <div className="mt-6">
            <RejoinPanel nextPath={nextPath} />
          </div>
        </div>
      </div>
    </main>
  )
}
