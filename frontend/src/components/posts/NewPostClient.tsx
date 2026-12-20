"use client"

import Link from "next/link"
import { useRouter } from "next/navigation"
import { FormEvent, KeyboardEvent, useEffect, useState } from "react"
import { FileText, Hash, X } from "lucide-react"
import { MarkdownBodyField } from "@/components/markdown/MarkdownBodyField"
import { PUBLISHED_MARKDOWN_DENSITY } from "@/lib/markdown/markdown-components"
import { PostComposerHeader } from "@/components/posts/PostComposerHeader"
import { SlideUrlField } from "@/components/posts/SlideUrlField"
import { PostFormatSelector } from "@/components/posts/PostFormatSelector"
import { createDocument, publishDocument } from "@/lib/api/documents"
import { ApiException } from "@/lib/api/client"
import { useGuestGate } from "@/lib/auth/guest-gate"
import { createLoginPath } from "@/lib/auth/redirects"
import type { PostFormat } from "@/types/document"

const MAX_TAGS = 12
const MAX_BODY_LENGTH = 50_000

type EditorTab = "write" | "preview"

function normalizeTagInput(value: string) {
  return value
    .replace(/^#+/, "")
    .trim()
    .toLowerCase()
}

export function NewPostClient({
  initialPostFormat = "article",
  initialProjectId = "",
}: {
  initialPostFormat?: PostFormat
  initialProjectId?: string
}) {
  const router = useRouter()
  const { isGuest, openRegisterGate } = useGuestGate()
  const [title, setTitle] = useState("")
  const [body, setBody] = useState("")
  const [bodyTab, setBodyTab] = useState<EditorTab>("write")
  const [postFormat, setPostFormat] = useState<PostFormat>(initialPostFormat)
  const [slideUrl, setSlideUrl] = useState("")
  const [projectId] = useState(initialProjectId)
  const [tags, setTags] = useState<string[]>([])
  const [tagDraft, setTagDraft] = useState("")
  const [savingDraft, setSavingDraft] = useState(false)
  const [publishing, setPublishing] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const busy = savingDraft || publishing

  useEffect(() => {
    if (isGuest) openRegisterGate("/posts/new")
  }, [isGuest, openRegisterGate])

  if (isGuest) {
    return (
      <div className="mx-auto flex min-h-full w-full max-w-lg flex-col justify-center px-5 py-16">
        <h1 className="text-xl font-semibold text-text-primary">投稿の作成には無料登録が必要です</h1>
        <p className="mt-2 text-sm leading-6 text-text-secondary">
          公開記事の閲覧はそのまま続けられます。作成・下書き・公開は登録後に利用できます。
        </p>
        <div className="mt-6 flex flex-wrap gap-3">
          <Link
            className="inline-flex h-10 items-center justify-center rounded-md bg-brand px-4 text-sm font-semibold text-brand-foreground transition-colors hover:bg-brand-hover"
            href={createLoginPath("/posts/new")}
          >
            無料登録 / ログイン
          </Link>
          <Link
            className="inline-flex h-10 items-center justify-center rounded-md border border-border-default px-4 text-sm font-semibold text-text-secondary transition-colors hover:bg-hover hover:text-text-primary"
            href="/posts"
          >
            公開タイムラインを見る
          </Link>
        </div>
      </div>
    )
  }

  function addTag(raw: string) {
    const tag = normalizeTagInput(raw)
    if (!tag) return
    if (!/^[\p{L}\p{N}_-]{1,32}$/u.test(tag)) {
      setError("ハッシュタグは文字・数字・_・- のみ（32文字以内）です")
      return
    }
    setError(null)
    setTags((current) => {
      if (current.includes(tag) || current.length >= MAX_TAGS) return current
      return [...current, tag]
    })
    setTagDraft("")
  }

  function removeTag(tag: string) {
    setTags((current) => current.filter((item) => item !== tag))
  }

  function handleTagKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Enter" || event.key === "," || event.key === " ") {
      event.preventDefault()
      addTag(tagDraft)
    }
    if (event.key === "Backspace" && !tagDraft && tags.length > 0) {
      removeTag(tags[tags.length - 1])
    }
  }

  function validateForDraft() {
    if (!title.trim()) {
      setError("タイトルを入力してください")
      return false
    }
    return true
  }

  function validateForPublish() {
    if (!validateForDraft()) return false
    if (postFormat === "article" && !body.trim()) {
      setError("テキスト投稿の本文を入力してください")
      return false
    }
    if (postFormat === "slide" && !slideUrl.trim()) {
      setError("スライド投稿の共有URLを入力してください")
      return false
    }
    return true
  }

  async function createPostDocument() {
    return createDocument({
      title: title.trim(),
      document_type: "draft",
      document_kind: "post",
      post_format: postFormat,
      excerpt: body.trim(),
      slide_url: postFormat === "slide" ? slideUrl.trim() || undefined : undefined,
      project_id: projectId || undefined,
      tags,
    })
  }

  async function handleSaveDraft(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy || !validateForDraft()) return

    setSavingDraft(true)
    setError(null)

    try {
      await createPostDocument()
      router.push("/posts/manage")
    } catch (createError) {
      console.error("[posts] failed to create draft", createError)
      setError(
        createError instanceof ApiException && createError.error.message
          ? createError.error.message
          : "下書きを保存できませんでした",
      )
    } finally {
      setSavingDraft(false)
    }
  }

  async function handlePublish() {
    if (busy || !validateForPublish()) return
    if (!window.confirm("この内容を自分の投稿として公開しますか？公開後はURLを知る誰でも読めます。")) {
      return
    }

    setPublishing(true)
    setError(null)

    let createdDocumentId: string | null = null

    try {
      const document = await createPostDocument()
      createdDocumentId = document.id
      const result = await publishDocument(document.id)
      router.push(result.public_url || `/p/${result.document.slug}`)
    } catch (publishError) {
      console.error("[posts] failed to publish post", publishError)
      if (createdDocumentId) {
        router.push(`/documents/${createdDocumentId}`)
        return
      }
      setError(
        publishError instanceof ApiException && publishError.error.message
          ? publishError.error.message
          : "公開に失敗しました",
      )
    } finally {
      setPublishing(false)
    }
  }

  return (
    <main className="mx-auto w-full max-w-3xl px-5 py-6 md:px-8">
      <form onSubmit={handleSaveDraft}>
        <PostComposerHeader
          action={
            <Link
              className="inline-flex h-10 items-center justify-center gap-2 rounded-md border border-border-default px-3 text-sm font-semibold text-text-secondary transition-colors hover:bg-hover hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
              href="/posts/manage?returnTo=%2Fposts%2Fnew"
            >
              <FileText aria-hidden className="h-4 w-4" />
              下書き
            </Link>
          }
          backHref="/posts"
          backLabel="投稿へ戻る"
          title="投稿を作成"
        />

        <article className="mt-6 space-y-6">
          <label className="grid gap-2">
            <span className="text-sm font-semibold text-text-secondary">タイトル</span>
            <input
              className="h-11 w-full rounded-md border border-border-default bg-primary px-3 text-sm text-text-primary outline-none placeholder:text-text-muted focus:border-brand focus:ring-2 focus:ring-brand/40"
              disabled={busy}
              onChange={(event) => setTitle(event.target.value)}
              placeholder={postFormat === "slide" ? "スライドのタイトル" : "タイトル"}
              value={title}
            />
          </label>

          <PostFormatSelector
            disabled={busy}
            onChange={setPostFormat}
            value={postFormat}
          />

          <div className="rounded-xl border border-border-default bg-card p-3">
            <div className="flex flex-wrap items-center gap-2">
              <Hash aria-hidden className="h-4 w-4 text-text-muted" />
              {tags.map((tag) => (
                <button
                  className="inline-flex items-center gap-1 rounded-full border border-border-default bg-primary px-2.5 py-1 text-xs font-medium text-text-secondary transition-colors hover:border-brand/40 hover:text-text-primary"
                  disabled={busy}
                  key={tag}
                  onClick={() => removeTag(tag)}
                  type="button"
                >
                  #{tag}
                  <X aria-hidden className="h-3 w-3" />
                </button>
              ))}
              <input
                aria-label="ハッシュタグを追加"
                className="min-w-[10rem] flex-1 bg-transparent text-sm text-text-primary outline-none placeholder:text-text-muted"
                disabled={busy || tags.length >= MAX_TAGS}
                onBlur={() => addTag(tagDraft)}
                onChange={(event) => setTagDraft(event.target.value)}
                onKeyDown={handleTagKeyDown}
                placeholder={tags.length >= MAX_TAGS ? "タグは最大12個まで" : "#renote Enterで追加"}
                value={tagDraft}
              />
            </div>
            <p className="mt-2 text-[11px] leading-5 text-text-muted">
              ハッシュタグは公開一覧の検索に使えます。
            </p>
          </div>

          {postFormat === "slide" ? (
            <SlideUrlField
              disabled={busy}
              onChange={setSlideUrl}
              onError={setError}
              value={slideUrl}
            />
          ) : null}

          <MarkdownBodyField
            background="primary"
            density="comfortable"
            disabled={busy}
            idPrefix="new-post-body"
            label={postFormat === "slide" ? "補足（任意）" : "本文"}
            maxLength={MAX_BODY_LENGTH}
            onChange={setBody}
            onTabChange={setBodyTab}
            placeholder={postFormat === "slide" ? "スライドの要点や補足を書く（任意）..." : "本文を書く..."}
            previewDensity={PUBLISHED_MARKDOWN_DENSITY}
            splitPreview
            tab={bodyTab}
            value={body}
          />
        </article>

        <div className="mt-8 space-y-3">
          <p className="text-xs leading-5 text-text-muted">
            公開されるのはタイトル・本文・スライドURL・ハッシュタグ・著者プロフィールです。作業内容は公開されません。
            下書きは投稿から改めて「承認して公開」できます。
          </p>
          {error && (
            <div className="rounded-lg border border-status-failed/30 bg-status-failed/10 p-4 text-sm text-status-failed">
              {error}
            </div>
          )}
          <button
            className="h-12 w-full rounded-md border border-border-default text-sm font-semibold text-text-secondary transition-colors hover:bg-hover hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40 disabled:cursor-not-allowed disabled:opacity-50"
            disabled={busy}
            type="submit"
          >
            {savingDraft ? "保存中…" : "下書きを保存"}
          </button>
          <button
            className="h-12 w-full rounded-md bg-brand text-sm font-semibold text-brand-foreground transition-colors hover:bg-brand-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40 disabled:cursor-not-allowed disabled:opacity-50"
            disabled={busy}
            onClick={() => void handlePublish()}
            type="button"
          >
            {publishing ? "公開中…" : "承認して公開"}
          </button>
        </div>
      </form>
    </main>
  )
}
