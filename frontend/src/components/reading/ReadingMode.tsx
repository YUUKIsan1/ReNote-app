"use client"

import { useEffect, useState } from "react"
import type { RefObject } from "react"
import { ListTree } from "lucide-react"
import { Drawer } from "@heroui/react/drawer"
import {
  buildTocEntries,
  nextChromeHidden,
  shouldShowToc,
  tocScrollBehavior,
  type TocEntry,
} from "@/lib/reading/reading-mode"

function prefersReducedMotion() {
  return typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches
}

const MOBILE_QUERY = "(max-width: 767px)"

function isInMobileChrome(target: EventTarget | null) {
  return target instanceof Element && target.closest("[data-mobile-chrome]") !== null
}

/**
 * モバイルの閲覧モード（）: 下へスクロールしたらヘッダーと Bottom Nav を隠し、上へ戻したら出す。
 * 新しい画面は作らず、<html data-reading-chrome="hidden"> を付け外しするだけ（CSS は globals.css）。
 */
export function useReadingChrome(enabled = true) {
  useEffect(() => {
    if (!enabled || typeof window === "undefined") return
    const root = document.documentElement
    const scroller = document.querySelector<HTMLElement>("main[data-app-scroll]")
    if (!scroller) return
    const media = window.matchMedia(MOBILE_QUERY)
    let hidden = false
    let lastY = scroller.scrollTop
    let frame = 0

    const apply = (next: boolean) => {
      hidden = next
      if (next && media.matches) root.dataset.readingChrome = "hidden"
      else delete root.dataset.readingChrome
    }

    const onScroll = () => {
      if (frame) return
      frame = requestAnimationFrame(() => {
        frame = 0
        const y = scroller.scrollTop
        const next = nextChromeHidden(hidden, lastY, y)
        if (next !== hidden || Math.abs(y - lastY) >= 12) lastY = y
        if (next !== hidden) apply(next)
      })
    }
    const onMediaChange = () => apply(hidden && media.matches)

    // キーボードでヘッダー / Bottom Nav にフォーカスが入ったら、隠していても表示に戻す。
    const onFocusIn = (event: FocusEvent) => {
      if (hidden && isInMobileChrome(event.target)) apply(false)
    }

    scroller.addEventListener("scroll", onScroll, { passive: true })
    media.addEventListener("change", onMediaChange)
    document.addEventListener("focusin", onFocusIn)
    return () => {
      document.removeEventListener("focusin", onFocusIn)
      scroller.removeEventListener("scroll", onScroll)
      media.removeEventListener("change", onMediaChange)
      if (frame) cancelAnimationFrame(frame)
      delete root.dataset.readingChrome
    }
  }, [enabled])
}

/** 長い文書のときだけ出す、見出しへ飛ぶ目次（モバイルは下から出るシート）。 */
export function ReadingToc({ bodyRef, contentKey, inDialog = false }: { bodyRef: RefObject<HTMLElement | null>; contentKey: string; inDialog?: boolean }) {
  const [entries, setEntries] = useState<TocEntry[]>([])
  const [open, setOpen] = useState(false)

  useEffect(() => {
    const body = bodyRef.current
    if (!body) return
    // 記事のタイトル（<header> 内の h1）は目次に入れない。
    const headings = Array.from(body.querySelectorAll<HTMLElement>("h1, h2, h3")).filter(
      (heading) => !heading.closest("header"),
    )
    const next = buildTocEntries(headings)
    // 目次から飛べるように、id がない見出しにだけ id を振る。
    headings.forEach((heading, index) => {
      if (!heading.id) heading.id = `reading-heading-${index + 1}`
    })
    const length = (body.textContent ?? "").length
    setEntries(shouldShowToc(next.length, length) ? next : [])
  }, [bodyRef, contentKey])

  if (entries.length === 0) return null

  function jump(id: string) {
    setOpen(false)
    requestAnimationFrame(() => {
      document.getElementById(id)?.scrollIntoView({ behavior: tocScrollBehavior(prefersReducedMotion()), block: "start" })
    })
  }

  return (
    <Drawer isOpen={open} onOpenChange={setOpen}>
      <Drawer.Trigger
        aria-label="目次を開く"
        className="fixed left-4 z-30 inline-flex h-11 items-center gap-1.5 rounded-full border border-border-default bg-card/95 px-4 text-sm font-semibold text-text-secondary shadow-lg backdrop-blur outline-none transition-[bottom] hover:text-text-primary focus-visible:ring-2 focus-visible:ring-brand/40 md:hidden print:hidden reading-toc-trigger"
      >
        <ListTree aria-hidden className="h-4 w-4" />
        目次
      </Drawer.Trigger>
      {/* 詳細モーダル（z-70）の中から開くときは、その上に出す。 */}
      <Drawer.Backdrop className={inDialog ? "z-[80]" : undefined} variant="blur">
        <Drawer.Content placement="bottom">
          <Drawer.Dialog className="max-h-[75dvh] border-t border-border-default bg-overlay pb-[max(1rem,env(safe-area-inset-bottom))] text-overlay-foreground shadow-2xl">
            <Drawer.Handle />
            <Drawer.CloseTrigger aria-label="目次を閉じる" />
            <Drawer.Header className="px-5 pb-2 pt-2">
              <Drawer.Heading className="text-lg font-semibold">目次</Drawer.Heading>
            </Drawer.Header>
            <Drawer.Body className="overflow-y-auto px-3 pb-2">
              <nav aria-label="目次">
                <ul className="space-y-1">
                  {entries.map((entry) => (
                    <li key={entry.id}>
                      <button
                        className={`flex min-h-11 w-full items-center rounded-lg px-3 text-left text-sm text-text-secondary transition-colors hover:bg-hover hover:text-text-primary ${
                          entry.level >= 3 ? "pl-8" : entry.level === 2 ? "pl-5" : "font-semibold"
                        }`}
                        onClick={() => jump(entry.id)}
                        type="button"
                      >
                        <span className="line-clamp-2">{entry.text}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </nav>
            </Drawer.Body>
          </Drawer.Dialog>
        </Drawer.Content>
      </Drawer.Backdrop>
    </Drawer>
  )
}
