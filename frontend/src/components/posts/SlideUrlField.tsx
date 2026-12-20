"use client"

import { DragEvent, useState } from "react"
import { ExternalLink } from "lucide-react"
import { SlidePreview } from "@/components/documents/SlidePreview"
import { describeSlideUrl } from "@/lib/documents/slide-preview"

function extractHttpUrl(dataTransfer: DataTransfer): string | null {
  const uriList = dataTransfer.getData("text/uri-list")
  const plain = dataTransfer.getData("text/plain")
  const fromUriList = uriList
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0 && !line.startsWith("#"))
  const candidate = (fromUriList || plain).trim()
  if (!candidate) return null

  try {
    const url = new URL(candidate)
    if (url.protocol !== "http:" && url.protocol !== "https:") return null
    if (!url.hostname) return null
    return url.toString()
  } catch {
    return null
  }
}

export function SlideUrlField({
  disabled = false,
  value,
  onChange,
  onError,
}: {
  disabled?: boolean
  value: string
  onChange: (value: string) => void
  onError?: (message: string | null) => void
}) {
  const [dragging, setDragging] = useState(false)
  const slideInfo = describeSlideUrl(value)

  function handleDragOver(event: DragEvent<HTMLDivElement>) {
    if (disabled) return
    event.preventDefault()
    event.dataTransfer.dropEffect = "copy"
    setDragging(true)
  }

  function handleDragLeave(event: DragEvent<HTMLDivElement>) {
    if (event.currentTarget.contains(event.relatedTarget as Node | null)) return
    setDragging(false)
  }

  function handleDrop(event: DragEvent<HTMLDivElement>) {
    if (disabled) return
    event.preventDefault()
    setDragging(false)

    if (event.dataTransfer.files?.length) {
      onError?.(
        "ファイルの直接アップロードはまだ未対応です。Canva / Google Slides / 公開PDFのURLをドロップまたは貼り付けてください。",
      )
      return
    }

    const url = extractHttpUrl(event.dataTransfer)
    if (!url) {
      onError?.("http(s) の公開URLだけドロップできます")
      return
    }

    onError?.(null)
    onChange(url)
  }

  return (
    <div
      className={`rounded-xl border border-dashed p-4 transition-colors ${
        dragging
          ? "border-brand bg-brand/10"
          : "border-border-default bg-card"
      }`}
      onDragLeave={handleDragLeave}
      onDragOver={handleDragOver}
      onDrop={handleDrop}
    >
      <div className="flex items-center gap-2 text-sm font-semibold text-text-primary">
        <ExternalLink aria-hidden className="h-4 w-4 text-brand" />
        スライドを添付
      </div>
      <p className="mt-1 text-xs leading-5 text-text-muted">
        Canva・Google スライドの共有URLは埋め込みで、公開PDFのURLは新しいタブで開くカードで表示します。
      </p>
      <input
        aria-label="スライドの共有URL"
        className="mt-3 h-11 w-full md:h-10 rounded-md border border-border-default bg-primary px-3 text-sm text-text-primary outline-none placeholder:text-text-muted focus:border-brand/60 disabled:cursor-not-allowed disabled:opacity-60"
        disabled={disabled}
        onChange={(event) => {
          onError?.(null)
          onChange(event.target.value)
        }}
        placeholder="https://www.canva.com/design/.../view"
        type="url"
        value={value}
      />
      <p className="mt-2 text-[11px] leading-5 text-text-muted">
        {dragging ? "ここにドロップして添付" : "リンクをこの枠へドラッグ&ドロップも可"}
      </p>
      {value.trim() ? (
        <div className="mt-4">
          {slideInfo.kind === "invalid" ? (
            <p className="text-xs leading-5 text-status-failed" role="status">
              {slideInfo.reason}
            </p>
          ) : (
            // 未対応の URL は、SlidePreview がカードの下に理由を出す。
            <SlidePreview url={value} />
          )}
        </div>
      ) : null}
    </div>
  )
}
