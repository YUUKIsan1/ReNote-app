"use client"

import Link from "next/link"
import { useRouter } from "next/navigation"
import { FormEvent, KeyboardEvent, useEffect, useState } from "react"
import { Hash, X } from "lucide-react"
import { MarkdownBodyField } from "@/components/markdown/MarkdownBodyField"
import { PUBLISHED_MARKDOWN_DENSITY } from "@/lib/markdown/markdown-components"
import { PostComposerHeader } from "@/components/posts/PostComposerHeader"
import { SlideUrlField } from "@/components/posts/SlideUrlField"
import { PostFormatSelector } from "@/components/posts/PostFormatSelector"
import { deleteDocument, fetchDocument, publishDocument, updateDocument } from "@/lib/api/documents"
import { ApiException } from "@/lib/api/client"
import type { PostFormat } from "@/types/document"
import { useConfirmDialog } from "@/components/common/ConfirmDialogProvider"
import { PageLoading } from "@/components/common/PageLoading"

const MAX_TAGS = 12
const MAX_BODY_LENGTH = 50_000

type EditorTab = "write" | "preview"

function normalizeTagInput(value: string) {
  return value.replace(/^#+/, "").trim().toLowerCase()
}

export function EditPostClient({ postId }: { postId: string }) {
  const router = useRouter()
  const confirmDelete = useConfirmDialog()
  const [title, setTitle] = useState("")
  const [body, setBody] = useState("")
  const [bodyTab, setBodyTab] = useState<EditorTab>("write")
  const [postFormat, setPostFormat] = useState<PostFormat>("article")
  const [slideUrl, setSlideUrl] = useState("")
  const [tags, setTags] = useState<string[]>([])
  const [tagDraft, setTagDraft] = useState("")
  const [publicationStatus, setPublicationStatus] = useState<"draft" | "published">("draft")
  const [slug, setSlug] = useState<string | null>(null)
  const [shipOn, setShipOn] = useState("")
  const [loading, setLoading] = useState(true)
  const [loadedPostId, setLoadedPostId] = useState<string | null>(null)
  const [isEditablePost, setIsEditablePost] = useState(false)
  const [saving, setSaving] = useState(false)
  const [publishing, setPublishing] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [reverting, setReverting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const busy = saving || publishing || deleting || reverting

  useEffect(() => {
    let active = true

    void fetchDocument(postId)
      .then((document) => {
        if (!active) return
        if (document.document_kind !== "post") {
          setError("この原稿は投稿ではありません")
          setIsEditablePost(false)
          setLoadedPostId(postId)
          setLoading(false)
          return
        }
        setIsEditablePost(true)
        setLoadedPostId(postId)
        setTitle(document.title)
        setBody(document.body || document.excerpt || "")
        setPostFormat(document.post_format)
        setSlideUrl(document.slide_url ?? "")
        setTags(document.tags ?? [])
        setPublicationStatus(document.publication_status === "published" ? "published" : "draft")
        setSlug(document.slug ?? null)
        setShipOn(document.ship_on ?? "")
        setError(null)
        setLoading(false)
      })
      .catch((fetchError: unknown) => {
        console.error("[posts] failed to fetch post for edit", fetchError)
        if (!active) return
        setError("投稿を取得できませんでした")
        setIsEditablePost(false)
        setLoadedPostId(postId)
        setLoading(false)
      })

    return () => {
      active = false
    }
  }, [postId])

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

  function validateTitle() {
    if (!title.trim()) {
      setError("タイトルを入力してください")
      return false
    }
    return true
  }

  function validateFormatContent({ requirePublishable }: { requirePublishable: boolean }) {
    if (!requirePublishable) return true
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

  async function handleSave(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy || !validateTitle()) return
    if (!validateFormatContent({ requirePublishable: publicationStatus === "published" })) return

    setSaving(true)
    setError(null)
    try {
      const document = await updateDocument(postId, {
        title: title.trim(),
        post_format: postFormat,
        excerpt: body.trim(),
        slide_url: postFormat === "slide" ? slideUrl.trim() : "",
        tags,
        ship_on: shipOn.trim() ? shipOn.trim() : null,
      })
      setPublicationStatus(document.publication_status === "published" ? "published" : "draft")
      setSlug(document.slug ?? null)
      router.push("/posts/manage")
    } catch (saveError) {
      console.error("[posts] failed to update post", saveError)
      setError(
        saveError instanceof ApiException && saveError.error.message
          ? saveError.error.message
          : "投稿を保存できませんでした",
      )
    } finally {
      setSaving(false)
    }
  }

  async function handlePublish() {
    if (busy || !validateTitle()) return
    if (!validateFormatContent({ requirePublishable: true })) return
    if (!window.confirm("この内容を自分の投稿として公開しますか？公開後はURLを知る誰でも読めます。")) return

    setPublishing(true)
    setError(null)
    try {
      await updateDocument(postId, {
        title: title.trim(),
        post_format: postFormat,
        excerpt: body.trim(),
        slide_url: postFormat === "slide" ? slideUrl.trim() : "",
        tags,
        ship_on: shipOn.trim() ? shipOn.trim() : null,
      })
      const result = await publishDocument(postId)
      router.push(result.public_url || `/p/${result.document.slug}`)
    } catch (publishError) {
      console.error("[posts] failed to publish post", publishError)
      setError(
        publishError instanceof ApiException && publishError.error.message
          ? publishError.error.message
          : "公開に失敗しました",
      )
    } finally {
      setPublishing(false)
    }
  }

  async function handleRevertToDocument() {
    if (busy || publicationStatus === "published") return
    if (!window.confirm("この投稿下書きをドキュメントに戻しますか？内容はそのままドキュメントに残ります。")) return

    setReverting(true)
    setError(null)
    try {
      await updateDocument(postId, { document_kind: "knowledge" })
      router.push(`/documents/${postId}`)
    } catch (revertError) {
      console.error("[posts] failed to revert post to document", revertError)
      setError("ドキュメントに戻せませんでした")
      setReverting(false)
    }
  }

  async function handleDelete() {
    if (busy) return
    const confirmed = await confirmDelete({
      title: publicationStatus === "published" ? "公開済みの投稿を削除しますか？" : "投稿下書きを削除しますか？",
      description: publicationStatus === "published"
        ? "公開ページも削除され、URLから読めなくなります。"
        : "削除した投稿下書きは元に戻せません。",
    })
    if (!confirmed) return

    setDeleting(true)
    setError(null)
    try {
      await deleteDocument(postId)
      router.push("/posts/manage")
    } catch (deleteError) {
      console.error("[posts] failed to delete post", deleteError)
      setError("投稿を削除できませんでした")
      setDeleting(false)
    }
  }

  if (loading || loadedPostId !== postId) {
    return <PageLoading label="投稿を読み込み中…" />
  }

  if (!isEditablePost) {
    return (
      <main className="mx-auto w-full max-w-3xl px-5 py-6 md:px-8">
        <PostComposerHeader
          backHref="/posts/manage"
          backLabel="投稿へ戻る"
          title="投稿を編集"
        />
        <p className="mt-6 text-sm text-text-secondary">{error ?? "この投稿は編集できません"}</p>
      </main>
    )
  }

  return (
    <main className="mx-auto w-full max-w-3xl px-5 py-6 md:px-8">
      <form onSubmit={handleSave}>
        <PostComposerHeader
          backHref="/posts/manage"
          backLabel="投稿へ戻る"
          title="投稿を編集"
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

          <label className="grid max-w-xs gap-2">
            <span className="text-sm font-semibold text-text-secondary">今日出す</span>
            <input
              className="h-11 w-full rounded-md border border-border-default bg-primary px-3 text-sm text-text-primary outline-none focus:border-brand focus:ring-2 focus:ring-brand/40"
              disabled={busy}
              onChange={(event) => setShipOn(event.target.value)}
              type="date"
              value={shipOn}
            />
            <span className="text-xs text-text-muted">ホームの今日欄に並べる日付。空欄で解除。</span>
          </label>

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
            idPrefix="edit-post-body"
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
          {error && (
            <div className="rounded-lg border border-status-failed/30 bg-status-failed/10 p-4 text-sm text-status-failed">
              {error}
            </div>
          )}
          <button
            className={`h-12 w-full rounded-md text-sm font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40 disabled:cursor-not-allowed disabled:opacity-50 ${
              publicationStatus === "published"
                ? "bg-brand text-brand-foreground hover:bg-brand-hover"
                : "border border-border-default text-text-secondary hover:bg-hover hover:text-text-primary"
            }`}
            disabled={busy}
            type="submit"
          >
            {saving ? "保存中…" : "保存する"}
          </button>
          {publicationStatus !== "published" && (
            <button
              className="h-12 w-full rounded-md bg-brand text-sm font-semibold text-brand-foreground transition-colors hover:bg-brand-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40 disabled:cursor-not-allowed disabled:opacity-50"
              disabled={busy}
              onClick={() => void handlePublish()}
              type="button"
            >
              {publishing ? "公開中…" : "承認して公開"}
            </button>
          )}
          {publicationStatus === "published" && slug && (
            <Link
              className="grid h-12 w-full place-items-center rounded-md border border-border-default text-sm font-semibold text-text-secondary transition-colors hover:bg-hover hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
              href={`/p/${slug}`}
            >
              公開ページ
            </Link>
          )}
          {publicationStatus !== "published" && (
            <button
              className="h-10 w-full text-sm font-semibold text-text-secondary transition-colors hover:bg-hover hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40 disabled:cursor-not-allowed disabled:opacity-50"
              disabled={busy}
              onClick={() => void handleRevertToDocument()}
              type="button"
            >
              {reverting ? "ドキュメントに戻しています…" : "ドキュメントに戻す"}
            </button>
          )}
          <button
            className="h-10 w-full text-sm font-semibold text-status-failed transition-colors hover:bg-status-failed/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40 disabled:cursor-not-allowed disabled:opacity-50"
            disabled={busy}
            onClick={() => void handleDelete()}
            type="button"
          >
            {deleting ? "削除中…" : "削除"}
          </button>
        </div>
      </form>
    </main>
  )
}
