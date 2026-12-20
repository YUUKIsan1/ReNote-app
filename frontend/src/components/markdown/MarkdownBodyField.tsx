"use client"

import { useDeferredValue, useRef } from "react"
import {
  Bold,
  BookOpenText,
  Code,
  Heading,
  Italic,
  Link,
  List,
  ListOrdered,
  Minus,
  Quote,
  Strikethrough,
} from "lucide-react"
import { MarkdownContent } from "@/components/markdown/MarkdownContent"
import type { MarkdownDensity } from "@/lib/markdown/markdown-components"
import { syncScrollByRatio } from "@/lib/markdown/scroll-sync"
import {
  applyMarkdownEditorAction,
  type MarkdownEditorActionId,
} from "@/lib/markdown-editor-actions"

type EditorTab = "write" | "preview"

const MARKDOWN_TOOLBAR_ACTIONS: Array<{
  id: MarkdownEditorActionId
  label: string
  icon: typeof Bold
  dividerAfter?: boolean
}> = [
  { id: "heading", label: "見出し", icon: Heading },
  { id: "bold", label: "太字", icon: Bold },
  { id: "italic", label: "斜体", icon: Italic },
  { id: "strikethrough", label: "取り消し線", icon: Strikethrough, dividerAfter: true },
  { id: "quote", label: "引用", icon: Quote },
  { id: "code", label: "コード", icon: Code },
  { id: "link", label: "リンク", icon: Link, dividerAfter: true },
  { id: "unordered-list", label: "箇条書き", icon: List },
  { id: "ordered-list", label: "番号付きリスト", icon: ListOrdered },
  { id: "horizontal-rule", label: "区切り線", icon: Minus },
]

export function MarkdownBodyField({
  background = "card",
  density = "compact",
  disabled = false,
  idPrefix,
  label,
  maxLength,
  placeholder,
  previewDensity,
  splitPreview = false,
  tab,
  value,
  onChange,
  onTabChange,
}: {
  background?: "card" | "primary"
  density?: "compact" | "comfortable"
  disabled?: boolean
  idPrefix: string
  label: string
  maxLength: number
  placeholder: string
  /** プレビューの描画密度。公開面と見た目を合わせる場合は PUBLISHED_MARKDOWN_DENSITY。省略時は density。 */
  previewDensity?: MarkdownDensity
  /** md（768px）以上で Write と Preview を左右に並べる（）。狭い幅では従来のタブ切り替え。 */
  splitPreview?: boolean
  tab: EditorTab
  value: string
  onChange: (value: string) => void
  onTabChange: (tab: EditorTab) => void
}) {
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const previewRef = useRef<HTMLDivElement>(null)
  // 長い本文でも入力を優先し、プレビューは遅れて追従させる。
  const previewValue = useDeferredValue(value)
  const surfaceClass = background === "card" ? "bg-card" : "bg-primary"
  const writeTabId = `${idPrefix}-write-tab`
  const previewTabId = `${idPrefix}-preview-tab`
  const panelId = `${idPrefix}-panel`
  const activeTabId = tab === "write" ? writeTabId : previewTabId
  const isComfortable = density === "comfortable"
  const panelMinHeight = isComfortable ? "min-h-[480px]" : "min-h-32"
  const splitWriteClass = splitPreview ? (tab === "preview" ? "hidden md:block" : "md:block") : ""
  const splitPreviewClass = splitPreview ? (tab === "write" ? "hidden md:block" : "md:block") : ""
  const splitScrollClass = splitPreview ? "md:max-h-[70dvh] md:overflow-y-auto" : ""
  const tabButtonVisibility = splitPreview ? "md:hidden" : ""
  const writeTextClass = isComfortable
    ? "px-4 py-4 text-base leading-8"
    : "px-3 py-3 text-xs leading-5"

  function applyToolbarAction(action: MarkdownEditorActionId) {
    if (disabled) return
    const textarea = textareaRef.current
    if (!textarea) return

    const selection = {
      start: textarea.selectionStart,
      end: textarea.selectionEnd,
    }

    const result = applyMarkdownEditorAction(value, selection, action)
    if (result.value.length > maxLength) return

    onChange(result.value)

    requestAnimationFrame(() => {
      textarea.focus()
      textarea.setSelectionRange(result.start, result.end)
    })
  }

  return (
    <div>
      <div className="flex items-center justify-between gap-3">
        <span className="text-xs font-semibold text-text-muted">{label}</span>
        <span className="inline-flex items-center gap-1 text-[11px] font-medium text-text-muted">
          <BookOpenText aria-hidden className="h-3 w-3" />
          Markdown
        </span>
      </div>

      <div className={`mt-2 overflow-hidden rounded-md border border-border-default ${surfaceClass}`}>
        <div
          aria-label={`${label}の表示モード`}
          className="flex h-9 items-center gap-1 border-b border-border-default bg-secondary/40 px-1"
          role="tablist"
        >
          <button
            aria-controls={panelId}
            aria-selected={tab === "write"}
            className={`h-7 shrink-0 rounded-md px-3 text-xs font-semibold transition-colors ${tabButtonVisibility} ${
              tab === "write"
                ? "bg-card text-text-primary"
                : "text-text-muted hover:bg-hover hover:text-text-primary"
            }`}
            disabled={disabled}
            id={writeTabId}
            onClick={() => onTabChange("write")}
            role="tab"
            type="button"
          >
            Write
          </button>
          <button
            aria-controls={panelId}
            aria-selected={tab === "preview"}
            className={`h-7 shrink-0 rounded-md px-3 text-xs font-semibold transition-colors ${tabButtonVisibility} ${
              tab === "preview"
                ? "bg-card text-text-primary"
                : "text-text-muted hover:bg-hover hover:text-text-primary"
            }`}
            disabled={disabled}
            id={previewTabId}
            onClick={() => onTabChange("preview")}
            role="tab"
            type="button"
          >
            Preview
          </button>

          {splitPreview && (
            <span className="hidden px-2 text-xs font-semibold text-text-muted md:inline">
              Write / Preview
            </span>
          )}

          {(tab === "write" || splitPreview) && (
            <div
              aria-label="Markdown書式"
              className={`ml-auto min-w-0 items-center gap-0.5 overflow-x-auto px-1 ${
                tab === "write" ? "flex" : "hidden md:flex"
              }`}
              role="toolbar"
            >
              {MARKDOWN_TOOLBAR_ACTIONS.map((action) => {
                const Icon = action.icon

                return (
                  <div className="flex items-center" key={action.id}>
                    <button
                      aria-label={action.label}
                      className="grid h-7 w-7 shrink-0 place-items-center rounded-md text-text-muted transition-colors hover:bg-hover hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40 disabled:cursor-not-allowed disabled:opacity-40"
                      disabled={disabled}
                      onClick={() => applyToolbarAction(action.id)}
                      title={action.label}
                      type="button"
                    >
                      <Icon aria-hidden className="h-3.5 w-3.5" />
                    </button>
                    {action.dividerAfter && (
                      <span
                        aria-hidden
                        className="mx-0.5 h-4 w-px shrink-0 bg-border-default"
                      />
                    )}
                  </div>
                )
              })}
            </div>
          )}
        </div>

        <div className={splitPreview ? "md:grid md:grid-cols-2 md:divide-x md:divide-border-default" : undefined}>
          {(tab === "write" || splitPreview) && (
            <div
              aria-labelledby={writeTabId}
              className={`${surfaceClass} ${splitWriteClass}`}
              id={tab === "write" ? panelId : undefined}
              role="tabpanel"
            >
              <textarea
                ref={textareaRef}
                className={`${panelMinHeight} ${splitScrollClass} w-full resize-y text-text-primary outline-none transition-colors placeholder:text-text-muted focus:bg-hover/30 disabled:cursor-not-allowed disabled:opacity-60 ${writeTextClass} ${surfaceClass}`}
                disabled={disabled}
                maxLength={maxLength}
                placeholder={placeholder}
                value={value}
                onChange={(event) => onChange(event.target.value)}
                onScroll={(event) => {
                  if (splitPreview) syncScrollByRatio(event.currentTarget, previewRef.current)
                }}
              />
            </div>
          )}
          {(tab === "preview" || splitPreview) && (
            <div
              aria-label={splitPreview ? `${label}のプレビュー` : undefined}
              aria-labelledby={splitPreview ? undefined : activeTabId}
              className={`${panelMinHeight} ${splitScrollClass} ${splitPreviewClass} min-w-0 px-3 py-3 ${isComfortable ? "px-4 py-4" : ""} ${surfaceClass}`}
              id={tab === "preview" ? panelId : undefined}
              ref={previewRef}
              role={splitPreview ? "region" : "tabpanel"}
            >
              {previewValue.trim().length > 0 ? (
                <MarkdownContent density={previewDensity ?? density} markdown={previewValue} />
              ) : (
                <p className={`${isComfortable ? "text-sm leading-6" : "text-xs leading-5"} text-text-muted`}>
                  プレビューする本文がありません
                </p>
              )}
            </div>
          )}
        </div>
      </div>

      <div className="mt-1 flex justify-end text-[11px] tabular-nums text-text-muted">
        {value.length}/{maxLength}
      </div>
    </div>
  )
}

export function MemoryMarkdownPreview({
  density = "compact",
  markdown,
}: {
  density?: "compact" | "comfortable"
  markdown: string
}) {
  return <MarkdownContent density={density} markdown={markdown} />
}
