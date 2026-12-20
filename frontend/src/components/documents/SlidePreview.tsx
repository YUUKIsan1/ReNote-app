"use client"

import { Button } from "@heroui/react/button"
import { Modal } from "@heroui/react/modal"
import { ExternalLink, FileText, Maximize2, Presentation } from "lucide-react"
import { useEffect, useRef, useState } from "react"
import { describeSlideUrl } from "@/lib/documents/slide-preview"

/** これを過ぎても読み込みが終わらなければ、失敗として「新しいタブで開く」を案内する。 */
const SLIDE_LOAD_TIMEOUT_MS = 15000

function OpenInNewTab({ className = "", href }: { className?: string; href: string }) {
  return (
    <a
      className={`inline-flex h-11 items-center justify-center gap-1.5 rounded-md border border-border-default bg-card px-3 text-sm font-semibold text-text-secondary transition-colors hover:bg-hover hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/50 md:h-9 ${className}`}
      href={href}
      rel="noopener noreferrer"
      target="_blank"
    >
      <ExternalLink aria-hidden className="h-4 w-4" />
      新しいタブで開く
    </a>
  )
}

function SlideFrame({ embedUrl, openUrl }: { embedUrl: string; openUrl: string | null }) {
  const frameBoxRef = useRef<HTMLDivElement>(null)
  const [status, setStatus] = useState<"loading" | "loaded" | "failed">("loading")
  // モーダルを開いたあと（クライアント）でだけ描画されるので、初期値で判定できる。
  const [canFullscreen] = useState(() => typeof document !== "undefined" && Boolean(document.fullscreenEnabled))

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setStatus((current) => (current === "loading" ? "failed" : current))
    }, SLIDE_LOAD_TIMEOUT_MS)
    return () => window.clearTimeout(timer)
  }, [embedUrl])

  return (
    <div>
      <div className="relative overflow-hidden rounded-md border border-border-default bg-primary" ref={frameBoxRef}>
        <iframe
          allow="fullscreen"
          allowFullScreen
          className="aspect-video h-auto w-full bg-primary [:fullscreen_&]:h-full"
          loading="lazy"
          onLoad={() => setStatus("loaded")}
          referrerPolicy="no-referrer"
          src={embedUrl}
          title="スライドプレビュー"
        />
        {status !== "loaded" ? (
          <div
            aria-live="polite"
            className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-card/95 px-4 text-center"
          >
            {status === "loading" ? (
              <p className="text-sm text-text-secondary">スライドを読み込んでいます…</p>
            ) : (
              <>
                <p className="text-sm text-text-secondary">スライドを表示できませんでした。共有設定を確認するか、新しいタブで開いてください。</p>
                {openUrl ? <OpenInNewTab href={openUrl} /> : null}
              </>
            )}
          </div>
        ) : null}
      </div>
      <div className="mt-3 flex flex-wrap justify-end gap-2">
        {canFullscreen ? (
          <button
            className="inline-flex h-11 items-center justify-center gap-1.5 rounded-md border border-border-default bg-card px-3 text-sm font-semibold text-text-secondary transition-colors hover:bg-hover hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/50 md:h-9"
            onClick={() => void frameBoxRef.current?.requestFullscreen?.().catch(() => undefined)}
            type="button"
          >
            <Maximize2 aria-hidden className="h-4 w-4" />
            全画面
          </button>
        ) : null}
        {/* iOS Safari などで全画面にできないときも、新しいタブで開ける。 */}
        {openUrl ? <OpenInNewTab href={openUrl} /> : null}
      </div>
    </div>
  )
}

export function SlidePreview({ compact = false, url }: { compact?: boolean; url: string }) {
  const info = describeSlideUrl(url)
  const { embedUrl, openUrl, thumbnailUrl } = info
  const [open, setOpen] = useState(false)
  const [thumbFailed, setThumbFailed] = useState(false)
  const showThumb = Boolean(thumbnailUrl) && !thumbFailed
  const ProviderIcon = info.kind === "pdf" ? FileText : Presentation
  const actionLabel = embedUrl ? "見る" : "新しいタブで開く"

  const preview = (
    <div className="relative overflow-hidden rounded-xl border border-border-default bg-primary">
      {showThumb ? (
        // eslint-disable-next-line @next/next/no-img-element -- Google thumbnail is a remote first-slide still
        <img
          alt="スライドの先頭ページ"
          className="aspect-video w-full object-cover"
          onError={() => setThumbFailed(true)}
          referrerPolicy="no-referrer"
          src={thumbnailUrl ?? undefined}
        />
      ) : (
        <div className="flex aspect-video w-full flex-col items-center justify-center gap-2 bg-card px-4 text-center">
          <ProviderIcon aria-hidden className="h-6 w-6 text-text-secondary" />
          <p className="text-sm font-semibold text-text-primary">{info.providerLabel}</p>
          {info.fileName ? <p className="max-w-full truncate text-xs text-text-muted">{info.fileName}</p> : null}
        </div>
      )}
      {embedUrl ? (
        <button
          aria-label={`${info.providerLabel}のスライドを見る`}
          className="absolute inset-0 flex items-end justify-end bg-primary/0 p-3 transition-colors hover:bg-primary/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand/50"
          onClick={() => setOpen(true)}
          type="button"
        >
          <span className="inline-flex h-11 items-center rounded-md bg-brand px-4 text-sm font-semibold text-brand-foreground shadow-sm md:h-9 md:px-3">
            {actionLabel}
          </span>
        </button>
      ) : openUrl ? (
        <a
          aria-label={`${info.fileName ?? info.providerLabel}を新しいタブで開く`}
          className="absolute inset-0 flex items-end justify-end p-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand/50"
          href={openUrl}
          rel="noopener noreferrer"
          target="_blank"
        >
          <span className="inline-flex h-11 items-center gap-1.5 rounded-md bg-brand px-4 text-sm font-semibold text-brand-foreground shadow-sm md:h-9 md:px-3">
            <ExternalLink aria-hidden className="h-4 w-4" />
            {actionLabel}
          </span>
        </a>
      ) : null}
    </div>
  )

  return (
    <>
      {compact ? (
        preview
      ) : (
        <section className="rounded-lg border border-border-default bg-card p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex min-w-0 items-center gap-2">
              <ProviderIcon aria-hidden className="h-4 w-4 text-text-secondary" />
              <h2 className="text-sm font-semibold text-text-primary">スライド資料</h2>
              <span className="truncate text-xs text-text-muted">{info.providerLabel}</span>
            </div>
          </div>
          <div className="mt-4">{preview}</div>
          {info.kind === "pdf" ? (
            <p className="mt-3 text-sm leading-6 text-text-secondary">PDF は埋め込まず、新しいタブで開きます。</p>
          ) : info.reason ? (
            <p className="mt-3 text-sm leading-6 text-text-secondary">{info.reason}</p>
          ) : null}
        </section>
      )}

      {embedUrl ? (
        <Modal isOpen={open} onOpenChange={setOpen}>
          <Modal.Backdrop className="bg-primary/70 backdrop-blur-sm">
            <Modal.Container className="p-0 sm:p-3" placement="center" size="lg">
              <Modal.Dialog className="w-full max-w-4xl rounded-none border border-border-default bg-card p-3 text-text-primary shadow-xl sm:rounded-xl sm:p-4">
                <Modal.Header className="flex items-start justify-between gap-4">
                  <Modal.Heading className="text-base font-semibold text-text-primary">
                    スライド（{info.providerLabel}）
                  </Modal.Heading>
                  <Button aria-label="閉じる" className="min-h-11 md:min-h-0" onPress={() => setOpen(false)} size="sm" variant="ghost">
                    閉じる
                  </Button>
                </Modal.Header>
                <Modal.Body className="mt-3 p-0">
                  {open ? <SlideFrame embedUrl={embedUrl} openUrl={openUrl} /> : null}
                </Modal.Body>
              </Modal.Dialog>
            </Modal.Container>
          </Modal.Backdrop>
        </Modal>
      ) : null}
    </>
  )
}
