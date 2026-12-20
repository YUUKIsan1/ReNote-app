import Link from "next/link"
import { redirect } from "next/navigation"
import { ArrowLeft, LockKeyhole } from "lucide-react"
import { UpdatePasswordForm } from "@/components/auth/UpdatePasswordForm"
import { hasSupabasePublicEnv } from "@/lib/supabase/env"
import { createSupabaseServerClient } from "@/lib/supabase/server"

export const dynamic = "force-dynamic"

export default async function UpdatePasswordPage() {
  if (!hasSupabasePublicEnv()) {
    redirect("/login")
  }

  const supabase = await createSupabaseServerClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()

  if (!user) {
    redirect("/login?error=reset")
  }

  return (
    <main className="flex min-h-screen flex-col bg-primary px-6 py-8 text-text-primary">
      <Link
        className="inline-flex h-10 items-center gap-2 rounded-lg px-2 text-sm font-semibold text-text-secondary transition-colors hover:bg-hover hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
        href="/settings/account#settings-password"
      >
        <ArrowLeft aria-hidden className="h-4 w-4" />
        設定へ戻る
      </Link>

      <section className="mx-auto mt-8 w-full max-w-md rounded-xl border border-border-default bg-card p-6 shadow-sm sm:p-8">
        <p className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.16em] text-text-muted">
          <LockKeyhole className="h-3.5 w-3.5" />
          PASSWORD
        </p>
        <h1 className="mt-3 text-2xl font-light text-text-primary">新しいパスワードを設定</h1>
        <p className="mt-3 text-sm leading-6 text-text-secondary">
          再設定メールのリンクから来た場合も、設定から変更する場合も、同じ手順です。
        </p>
        <div className="mt-6">
          <UpdatePasswordForm submitLabel="パスワードを更新する" successRedirect="/dashboard" />
        </div>
      </section>
    </main>
  )
}
