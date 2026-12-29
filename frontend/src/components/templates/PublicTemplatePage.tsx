"use client"

import { useEffect, useRef, useState } from "react"
import Link from "next/link"
import { ArrowLeft } from "lucide-react"
import { useRouter } from "next/navigation"
import { createSupabaseBrowserClient } from "@/lib/supabase/client"
import { ApiException } from "@/lib/api/client"
import { cloneTemplate, type PublicTemplate } from "@/lib/api/project-templates"
import { createLoginPath } from "@/lib/auth/redirects"
import { TemplateContent } from "./TemplateContent"

export function PublicTemplatePage({ template, slug, returning, fromGallery }: {
  template: PublicTemplate; slug: string; returning: boolean; fromGallery?: boolean
}) {
  const [viewer, setViewer] = useState<string | null>()
  useEffect(() => {
    const { data } = createSupabaseBrowserClient().auth.onAuthStateChange((_event, session) => {
      setViewer(session?.user.id ?? null)
    })
    return () => data.subscription.unsubscribe()
  }, [])
  return (
    <main className="min-h-dvh bg-primary text-text-primary">
      <div className="mx-auto max-w-2xl px-4 pb-52 pt-10 sm:px-6 sm:pt-16">
        {fromGallery && (
          <Link href="/templates" className="mb-5 inline-flex min-h-11 items-center gap-2 text-sm text-text-secondary hover:text-brand focus-visible:outline-brand">
            <ArrowLeft size={16} aria-hidden />ギャラリーに戻る
          </Link>
        )}
        <TemplateContent template={template} />
      </div>
      <footer className="fixed inset-x-0 bottom-0 border-t border-border-default bg-primary px-4 pt-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))]">
        <div className="mx-auto max-w-lg space-y-2 text-center">
          {viewer ? <CloneButton key={viewer} owner={viewer} slug={slug} returning={returning} /> :
            viewer === null ? <a className="action-primary w-full" href={createLoginPath(`/t/${slug}?auto_clone=1`)}>
              ReNote でこの型を使う（無料）
            </a> : <p className="py-3 text-sm text-text-muted" role="status">ログイン状態を確認中…</p>}
        </div>
      </footer>
    </main>
  )
}

function CloneButton({ owner, slug, returning }: { owner: string; slug: string; returning: boolean }) {
  const router = useRouter()
  const key = useRef("")
  const active = useRef(false)
  const pending = useRef(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  useEffect(() => {
    active.current = true
    return () => { active.current = false }
  }, [])
  async function clone() {
    if (pending.current) return
    pending.current = true
    setBusy(true)
    setError("")
    try {
      key.current ||= crypto.randomUUID()
      const result = await cloneTemplate(slug, owner, key.current)
      if (active.current) router.replace(`/projects/${result.project_id}`)
    } catch (cause) {
      setError(cause instanceof ApiException && cause.status === 404 ? "このテンプレートの公開は終了しました" :
        cause instanceof ApiException && cause.status === 429 ? "複製の上限に達しました。時間をおいてお試しください" :
        "複製できませんでした。もう一度お試しください")
      pending.current = false
      setBusy(false)
    }
  }
  return <>
    {error ? <p role="alert" className="text-sm text-status-failed">{error}</p> :
      returning && <p className="text-sm text-brand">ログインしました。あと1タップで使えます</p>}
    <button type="button" className={`action-primary w-full ${returning ? "ring-2 ring-brand ring-offset-2 ring-offset-primary" : ""}`}
      disabled={busy} onClick={clone}>{busy ? "複製しています…" : "この型を自分の ReNote に複製する"}</button>
  </>
}
