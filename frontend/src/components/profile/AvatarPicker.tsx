"use client"

/* Supabase Storage returns a public URL from a runtime-configured domain. */
/* eslint-disable @next/next/no-img-element */

import { ImagePlus, Loader2, Trash2, UserRound } from "lucide-react"
import { useId, useRef, useState } from "react"
import { avatarUploadErrorMessage } from "@/lib/profile/avatar-upload"
import { createSupabaseBrowserClient } from "@/lib/supabase/client"

const MAX_AVATAR_BYTES = 5 * 1024 * 1024
const ACCEPTED_TYPES = new Set(["image/jpeg", "image/png", "image/webp"])

function extensionFor(file: File) {
  if (file.type === "image/png") return "png"
  if (file.type === "image/webp") return "webp"
  return "jpg"
}

export function AvatarPicker({
  avatarUrl,
  disabled = false,
  initials,
  onChange,
}: {
  avatarUrl: string
  disabled?: boolean
  initials?: string
  onChange: (url: string) => void
}) {
  const inputId = useId()
  const inputRef = useRef<HTMLInputElement>(null)
  const [uploading, setUploading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function upload(file: File) {
    if (!ACCEPTED_TYPES.has(file.type)) {
      setError("JPEG・PNG・WebP形式の画像を選択してください。")
      return
    }
    if (file.size > MAX_AVATAR_BYTES) {
      setError("画像は5 MB以下にしてください。")
      return
    }

    setUploading(true)
    setError(null)
    try {
      const supabase = createSupabaseBrowserClient()
      const { data: sessionData, error: sessionError } = await supabase.auth.getSession()
      const userId = sessionData.session?.user.id
      if (sessionError || !sessionData.session?.access_token || !userId) {
        throw new Error("ログイン状態を確認できませんでした。")
      }

      const path = `${userId}/${crypto.randomUUID()}.${extensionFor(file)}`
      const { error: uploadError } = await supabase.storage.from("avatars").upload(path, file, {
        cacheControl: "3600",
        contentType: file.type,
        upsert: false,
      })
      if (uploadError) throw uploadError

      const { data } = supabase.storage.from("avatars").getPublicUrl(path)
      onChange(`${data.publicUrl}?v=${Date.now()}`)
    } catch (uploadError) {
      setError(avatarUploadErrorMessage(uploadError))
    } finally {
      setUploading(false)
      if (inputRef.current) inputRef.current.value = ""
    }
  }

  return (
    <div className="grid gap-3">
      <div className="flex items-center gap-4">
        {avatarUrl ? (
          <img alt="選択中のプロフィール画像" className="h-16 w-16 rounded-full border border-border-default object-cover" src={avatarUrl} />
        ) : (
          <span className="grid h-16 w-16 place-items-center rounded-full bg-brand-muted text-sm font-semibold text-text-primary">
            {initials || <UserRound aria-hidden className="h-6 w-6" />}
          </span>
        )}
        <div className="min-w-0">
          <input
            accept="image/jpeg,image/png,image/webp"
            className="sr-only"
            disabled={disabled || uploading}
            id={inputId}
            onChange={(event) => {
              const file = event.target.files?.[0]
              if (file) void upload(file)
            }}
            ref={inputRef}
            type="file"
          />
          <label
            className={`inline-flex h-10 items-center gap-2 rounded-lg border border-border-default bg-primary px-3 text-sm font-semibold text-text-secondary transition-colors hover:bg-hover hover:text-text-primary focus-within:outline-none focus-within:ring-2 focus-within:ring-brand/40 ${disabled || uploading ? "cursor-not-allowed opacity-50" : "cursor-pointer"}`}
            htmlFor={inputId}
          >
            {uploading ? <Loader2 aria-hidden className="h-4 w-4 animate-spin" /> : <ImagePlus aria-hidden className="h-4 w-4" />}
            {uploading ? "アップロード中…" : "写真を選ぶ"}
          </label>
          <p className="mt-1.5 text-xs text-text-muted">JPEG・PNG・WebP、5 MBまで</p>
        </div>
      </div>
      {avatarUrl && (
        <button
          className="inline-flex h-8 w-fit items-center gap-1.5 rounded-md px-2 text-xs font-semibold text-text-secondary transition-colors hover:bg-hover hover:text-text-primary disabled:cursor-not-allowed disabled:opacity-50"
          disabled={disabled || uploading}
          onClick={() => onChange("")}
          type="button"
        >
          <Trash2 aria-hidden className="h-3.5 w-3.5" />
          写真を削除
        </button>
      )}
      {error && <p className="text-xs text-status-failed" role="alert">{error}</p>}
    </div>
  )
}
