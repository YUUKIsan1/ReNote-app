"use client"

import { Button } from "@heroui/react/button"
import { Modal } from "@heroui/react/modal"
import Link from "next/link"
import { ArrowRight, MessageSquareWarning, X } from "lucide-react"
import { useEffect, useState } from "react"
import {
  dismissOperatorAnnouncement,
  readDismissedOperatorAnnouncement,
  visibleOperatorAnnouncement,
} from "@/lib/home/announcement-dismissal"
import type { DashboardAnnouncement } from "@/types/dashboard"

// Home の「お知らせ」: 運営からのお知らせだけを出す（）。
// 日々の記録のチェックは Home から外し、メモ・ジャーナル・Focus の各画面で扱う。
export function HomeNotices({
  announcements,
  loading,
}: {
  announcements: DashboardAnnouncement[]
  loading: boolean
}) {
  const [selectedAnnouncement, setSelectedAnnouncement] = useState<DashboardAnnouncement | null>(null)
  const [dismissedAnnouncementId, setDismissedAnnouncementId] = useState<string | null | undefined>(undefined)
  const latestAnnouncement = latestOperatorAnnouncement(announcements)
  const visibleAnnouncement = visibleOperatorAnnouncement(latestAnnouncement, dismissedAnnouncementId)

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      setDismissedAnnouncementId(readDismissedOperatorAnnouncement(window.localStorage))
    })

    return () => window.cancelAnimationFrame(frame)
  }, [])

  function dismissAnnouncement(announcement: DashboardAnnouncement) {
    dismissOperatorAnnouncement(announcement.id, window.localStorage)
    setDismissedAnnouncementId(announcement.id)
    setSelectedAnnouncement(null)
  }

  if (loading) return <HomeNoticesSkeleton />
  if (!visibleAnnouncement) return null

  return (
    <>
      <section aria-label="ホームのお知らせ" className="mb-8 space-y-3 pr-16 md:pr-0">
        {visibleAnnouncement && (
          <div className="rounded-xl border border-border-default bg-card p-4 sm:p-5 md:pr-20 xl:pr-5">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2">
                <MessageSquareWarning aria-hidden className="h-4 w-4 text-text-secondary" />
                <div>
                  <p className="text-xs font-semibold uppercase tracking-wider text-text-muted">FROM RENOTE</p>
                  <h2 className="mt-1 text-base font-semibold text-text-primary">運営からのお知らせ</h2>
                </div>
              </div>
              <button
                aria-label="運営からのお知らせを閉じる"
                className="grid h-11 w-11 shrink-0 place-items-center rounded-lg text-text-muted transition-colors hover:bg-hover hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
                onClick={() => dismissAnnouncement(visibleAnnouncement)}
                type="button"
              >
                <X aria-hidden className="h-4 w-4" />
              </button>
            </div>
            <button
              aria-haspopup="dialog"
              className="group mt-3 flex min-h-14 w-full items-center gap-3 py-3 text-left outline-none transition-colors hover:text-brand focus-visible:ring-2 focus-visible:ring-brand/50"
              onClick={() => setSelectedAnnouncement(visibleAnnouncement)}
              type="button"
            >
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-medium text-text-primary">{visibleAnnouncement.title}</span>
                <span className="mt-0.5 block text-xs leading-5 text-text-muted">{visibleAnnouncement.body}</span>
              </span>
              <ArrowRight aria-hidden className="h-4 w-4 shrink-0 text-text-muted transition-transform group-hover:translate-x-0.5 group-hover:text-brand" />
            </button>
          </div>
        )}
      </section>

      <Modal
        isOpen={selectedAnnouncement !== null}
        onOpenChange={(isOpen) => {
          if (!isOpen) setSelectedAnnouncement(null)
        }}
      >
        <Modal.Backdrop className="bg-primary/70 backdrop-blur-sm">
          <Modal.Container className="p-3" placement="center" size="lg">
            <Modal.Dialog className="w-full max-w-lg border border-border-default bg-card p-5 text-text-primary shadow-xl">
              <Modal.Header className="flex items-start justify-between gap-4">
                <div>
                  <p className="text-xs font-semibold uppercase tracking-wider text-text-muted">FROM RENOTE</p>
                  <Modal.Heading className="mt-1 text-lg font-semibold text-text-primary">
                    {selectedAnnouncement?.title}
                  </Modal.Heading>
                </div>
                <Button aria-label="閉じる" onPress={() => setSelectedAnnouncement(null)} size="sm" variant="ghost">
                  閉じる
                </Button>
              </Modal.Header>
              <Modal.Body className="mt-6 p-0">
                <p className="whitespace-pre-wrap text-sm leading-6 text-text-secondary">
                  {selectedAnnouncement?.body}
                </p>
                {selectedAnnouncement?.published_at && (
                  <time className="mt-4 block text-xs tabular-nums text-text-muted">
                    {formatAnnouncementDate(selectedAnnouncement.published_at)}
                  </time>
                )}
                {selectedAnnouncement?.href && (
                  <div className="mt-6 flex justify-end">
                    <Link
                      className="inline-flex h-10 items-center gap-2 rounded-lg bg-brand px-4 text-sm font-medium text-brand-foreground transition-colors hover:bg-brand-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
                      href={selectedAnnouncement.href}
                      onClick={() => setSelectedAnnouncement(null)}
                    >
                      関連ページを開く
                      <ArrowRight aria-hidden className="h-4 w-4" />
                    </Link>
                  </div>
                )}
              </Modal.Body>
            </Modal.Dialog>
          </Modal.Container>
        </Modal.Backdrop>
      </Modal>
    </>
  )
}

function latestOperatorAnnouncement(
  announcements: DashboardAnnouncement[],
): DashboardAnnouncement | null {
  if (announcements.length === 0) return null

  return [...announcements].sort((left, right) => {
    const leftTime = left.published_at ? new Date(left.published_at).getTime() : 0
    const rightTime = right.published_at ? new Date(right.published_at).getTime() : 0
    return rightTime - leftTime
  })[0]
}

function formatAnnouncementDate(value: string): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value

  return new Intl.DateTimeFormat("ja-JP", {
    dateStyle: "long",
    timeStyle: "short",
  }).format(date)
}

function HomeNoticesSkeleton() {
  return (
    <section aria-busy="true" aria-label="ホームのお知らせを読み込み中" className="mb-8 space-y-3 pr-16 md:pr-0">
      <div className="h-28 animate-pulse rounded-xl border border-border-default bg-card" />
    </section>
  )
}
