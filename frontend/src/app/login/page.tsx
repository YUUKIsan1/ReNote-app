import { redirect } from "next/navigation"
import Image from "next/image"
import Link from "next/link"
import { ArrowLeft } from "lucide-react"
import { EmailAuthForm } from "@/components/auth/EmailAuthForm"
import { GoogleLoginButton } from "@/components/auth/GoogleLoginButton"
import { getSafeRedirectPath } from "@/lib/auth/redirects"
import { hasSupabasePublicEnv } from "@/lib/supabase/env"
import { createSupabaseServerClient } from "@/lib/supabase/server"

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{
    next?: string | string[]
    error?: string | string[]
    withdrawn?: string | string[]
    mode?: string | string[]
  }>
}) {
  const params = await searchParams
  const nextParam = Array.isArray(params.next) ? params.next[0] : params.next
  const errorParam = Array.isArray(params.error) ? params.error[0] : params.error
  const withdrawnParam = Array.isArray(params.withdrawn) ? params.withdrawn[0] : params.withdrawn
  const modeParam = Array.isArray(params.mode) ? params.mode[0] : params.mode
  const nextPath = getSafeRedirectPath(nextParam)
  const returnToPosts =
    nextPath === "/posts" ||
    nextPath.startsWith("/posts/") ||
    nextPath.startsWith("/p/") ||
    nextPath.startsWith("/u/")
  const backHref =
    returnToPosts && (nextPath.startsWith("/p/") || nextPath.startsWith("/u/"))
      ? nextPath
      : returnToPosts
        ? "/posts"
        : "/"
  const backLabel = returnToPosts ? "投稿へ戻る" : "HPに戻る"

  if (!hasSupabasePublicEnv()) {
    return (
      <main className="flex min-h-screen flex-col items-center justify-center bg-primary px-6 py-8 text-center text-text-primary">
        <h1 className="text-2xl font-semibold">ログイン設定が未完了です</h1>
        <p className="mt-3 max-w-md text-sm leading-6 text-text-secondary">
          Vercel に <code className="text-text-primary">NEXT_PUBLIC_SUPABASE_URL</code> と{" "}
          <code className="text-text-primary">NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY</code>{" "}
          を設定し、Redeploy してください。
        </p>
        <Link className="mt-6 text-sm font-semibold text-brand hover:text-brand-hover" href="/">
          HPに戻る
        </Link>
      </main>
    )
  }

  const supabase = await createSupabaseServerClient()
  const { data: { user } } = await supabase.auth.getUser()

  if (user) {
    redirect(nextPath)
  }

  const showChoice = !modeParam && !errorParam && !withdrawnParam
  const isSignup = modeParam === "signup"
  const modeHref = (mode: "login" | "signup") =>
    `/login?mode=${mode}&next=${encodeURIComponent(nextPath)}`

  const mascotImage = (className: string, sizes: string) => (
    <Image
      alt=""
      className={`mx-auto h-auto w-full [mask-image:radial-gradient(ellipse_at_center,black_60%,transparent_98%)] ${className}`}
      height={585}
      priority
      sizes={sizes}
      src="/login-mascot.png"
      width={754}
    />
  )

  const wordmark = (
    <>
      <p className="text-2xl font-semibold tracking-tight lg:text-3xl">
        <span className="text-text-primary">Re</span>
        <span className="text-brand">Note</span>
      </p>
      <p className="mt-2 text-xs font-light tracking-[0.3em] text-text-muted lg:text-sm lg:text-text-secondary">
        思考を簡単に整理・管理しよう
      </p>
    </>
  )

  return (
    <main className="relative flex min-h-screen flex-col overflow-hidden bg-primary text-text-primary">
      <div aria-hidden className="app-canvas-grid pointer-events-none absolute inset-0" />
      <div
        aria-hidden
        className="pointer-events-none absolute -top-40 left-1/2 h-80 w-[42rem] -translate-x-1/2 rounded-full bg-brand/10 blur-3xl"
      />

      <div className="relative z-10 px-6 pt-6">
        <Link
          className="inline-flex h-10 items-center gap-2 rounded-lg px-2 text-sm font-semibold text-text-secondary transition-colors hover:bg-hover hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
          href={showChoice ? backHref : `/login?next=${encodeURIComponent(nextPath)}`}
        >
          <ArrowLeft aria-hidden className="h-4 w-4" />
          {showChoice ? backLabel : "戻る"}
        </Link>
      </div>

      {showChoice ? (
        <div className="relative z-10 mx-auto flex w-full max-w-[420px] flex-1 flex-col items-center justify-center px-6 pb-10 pt-4 text-center">
          {mascotImage("-mt-4 max-w-[300px] lg:max-w-[340px]", "(max-width: 1024px) 75vw, 340px")}
          <div className="mt-2">{wordmark}</div>

          <div className="mt-10 grid w-full gap-3">
            <Link
              className="inline-flex h-12 items-center justify-center rounded-xl bg-brand px-4 text-sm font-semibold text-brand-foreground transition-colors hover:bg-brand-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
              href={modeHref("login")}
            >
              ログイン
            </Link>
            <Link
              className="inline-flex h-12 items-center justify-center rounded-xl border border-border-default bg-card px-4 text-sm font-semibold text-text-secondary transition-colors hover:border-text-muted hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
              href={modeHref("signup")}
            >
              サインアップ
            </Link>
          </div>

          <p className="mt-6 text-center text-[11px] leading-5 text-text-muted">
            ログインまたはサインアップすることで、
            <br />
            ReNote の利用に同意したものとみなされます。
          </p>
        </div>
      ) : (
        <div className="relative z-10 mx-auto grid w-full max-w-[1080px] flex-1 items-center gap-12 px-6 pb-16 pt-10 lg:grid-cols-[1.05fr_440px]">
          <section className="hidden lg:block">
            {mascotImage("max-w-[440px]", "(min-width: 1024px) 440px, 0px")}
            <div className="mt-8 text-center">{wordmark}</div>
          </section>

          <section className="w-full">
            <div className="app-surface rounded-2xl p-6 sm:p-8">
              <header>
                <h2 className="text-2xl font-light text-text-primary">
                  {isSignup ? "サインアップ" : "ログイン"}
                </h2>
                <p className="mt-2 text-sm leading-6 text-text-secondary">
                  {isSignup
                    ? "アカウントを作成して、作業と記録を始めます。"
                    : "メールアドレス、またはGoogleアカウントで作業を再開します。"}
                </p>
              </header>

              {errorParam === "reset" ? (
                <p className="mt-5 rounded-lg border border-status-failed/30 bg-status-failed/10 px-4 py-3 text-sm text-status-failed">
                  パスワード再設定のリンクが無効です。もう一度メールを送ってください。
                </p>
              ) : errorParam ? (
                <p className="mt-5 rounded-lg border border-status-failed/30 bg-status-failed/10 px-4 py-3 text-sm text-status-failed">
                  ログインに失敗しました。もう一度お試しください。
                </p>
              ) : null}

              {withdrawnParam === "1" && (
                <p className="mt-5 rounded-lg border border-status-approved/30 bg-status-approved/10 px-4 py-3 text-sm text-status-approved">
                  退会が完了しました。アカウントとデータを削除しました。もう一度始める場合は「初めての方」から新規登録してください。
                </p>
              )}

              <div className="mt-6">
                <EmailAuthForm initialMode={isSignup ? "signup" : "login"} nextPath={nextPath} />
              </div>

              <div className="my-6 grid grid-cols-[1fr_auto_1fr] items-center gap-3">
                <span className="h-px bg-border-default" />
                <span className="text-[11px] font-semibold uppercase tracking-[0.14em] text-text-muted">
                  OR
                </span>
                <span className="h-px bg-border-default" />
              </div>

              <div>
                <GoogleLoginButton nextPath={nextPath} />
              </div>

              <p className="mt-5 text-center text-[11px] leading-5 text-text-muted">
                {isSignup
                  ? "登録することで、ReNote の利用に同意したものとみなされます。"
                  : "ログインすることで、ReNote の利用に同意したものとみなされます。"}
              </p>
            </div>
          </section>
        </div>
      )}
    </main>
  )
}
