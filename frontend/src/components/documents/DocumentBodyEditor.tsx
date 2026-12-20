"use client"

import { useDeferredValue, useRef } from "react"
import type { RefObject } from "react"
import { MarkdownContent } from "@/components/markdown/MarkdownContent"
import { PUBLISHED_MARKDOWN_DENSITY } from "@/lib/markdown/markdown-components"
import { syncScrollByRatio } from "@/lib/markdown/scroll-sync"
import { useDocumentWikiLinks } from "@/hooks/useDocumentWikiLinks"

/**
 * Document 本文の編集欄（/ 親 ）。
 * - 768px 以上: 左に書く欄、右にプレビュー（公開ページと同じ描画）。
 * - それ未満: 「書く / プレビュー」の切り替え。
 * textarea は DocumentEditToolbar（キーボード上のツールバー）と ref を共有する。
 */
export type DocumentBodyMode = "write" | "preview"

export function DocumentBodyEditor({
  mode,
  onChange,
  onModeChange,
  placeholder,
  sourcePath = null,
  textareaRef,
  value,
}: {
  /** 親が持つ（プレビュー中はキーボード上の書式ボタンを無効にするため）。 */
  mode: DocumentBodyMode
  onChange: (value: string) => void
  onModeChange: (mode: DocumentBodyMode) => void
  placeholder: string
  /** Obsidian 取り込み時の相対パス（同じフォルダのリンクを優先するため）。 */
  sourcePath?: string | null
  textareaRef: RefObject<HTMLTextAreaElement | null>
  value: string
}) {
  const previewRef = useRef<HTMLDivElement>(null)
  const previewValue = useDeferredValue(value)
  const obsidian = useDocumentWikiLinks(true, sourcePath)
  const tabClass = (active: boolean) =>
    `h-11 flex-1 rounded-md text-sm font-semibold transition-colors ${
      active ? "bg-card text-text-primary" : "text-text-muted hover:bg-hover hover:text-text-primary"
    }`

  return (
    <div className="mt-8">
      <div aria-label="本文の表示" className="flex gap-1 rounded-lg bg-secondary/40 p-1 md:hidden" role="tablist">
        <button aria-selected={mode === "write"} className={tabClass(mode === "write")} onClick={() => onModeChange("write")} role="tab" type="button">
          書く
        </button>
        <button aria-selected={mode === "preview"} className={tabClass(mode === "preview")} onClick={() => onModeChange("preview")} role="tab" type="button">
          プレビュー
        </button>
      </div>

      <div className="mt-4 md:mt-0 md:grid md:grid-cols-2 md:gap-6">
        <label className={mode === "preview" ? "hidden md:block" : "block"}>
          <span className="sr-only">本文</span>
          <textarea
            ref={textareaRef}
            className="min-h-[50dvh] w-full resize-none bg-transparent text-base leading-8 text-text-primary outline-none placeholder:text-text-muted md:h-[70dvh] md:overflow-y-auto"
            onChange={(event) => onChange(event.target.value)}
            onScroll={(event) => syncScrollByRatio(event.currentTarget, previewRef.current)}
            placeholder={placeholder}
            value={value}
          />
        </label>

        <section
          aria-label="本文のプレビュー"
          className={`${mode === "write" ? "hidden md:block" : "block"} min-h-[50dvh] min-w-0 md:h-[70dvh] md:overflow-y-auto md:border-l md:border-border-default md:pl-6`}
          ref={previewRef}
        >
          {previewValue.trim().length > 0 ? (
            <MarkdownContent density={PUBLISHED_MARKDOWN_DENSITY} markdown={previewValue} obsidian={obsidian} />
          ) : (
            <p className="text-sm text-text-muted">プレビューする本文がありません</p>
          )}
        </section>
      </div>
    </div>
  )
}
