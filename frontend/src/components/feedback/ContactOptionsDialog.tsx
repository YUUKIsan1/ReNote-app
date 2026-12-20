"use client"

import { Button } from "@heroui/react/button"
import { Modal } from "@heroui/react/modal"
import { Bug, ExternalLink, Lightbulb, MessageCircleQuestion } from "lucide-react"
import { useState, type ReactNode } from "react"
import { buildErrorReportUrl } from "@/lib/error-report"
import { getFeatureRequestFormUrl } from "@/lib/feature-request"

export function ContactOptionsDialog() {
  const [open, setOpen] = useState(false)
  const featureRequestUrl = getFeatureRequestFormUrl()
  const errorReportUrl = buildErrorReportUrl({
    path: typeof window !== "undefined" ? window.location.href : null,
  })

  return (
    <>
      <button
        aria-haspopup="dialog"
        className="inline-flex h-10 items-center justify-center gap-2 rounded-md bg-brand px-4 text-sm font-semibold text-brand-foreground transition-colors hover:bg-brand-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
        onClick={() => setOpen(true)}
        type="button"
      >
        <MessageCircleQuestion aria-hidden className="h-4 w-4" />
        問い合わせる
      </button>

      <Modal isOpen={open} onOpenChange={setOpen}>
        <Modal.Backdrop className="bg-primary/70 backdrop-blur-sm">
          <Modal.Container className="p-3" placement="center" size="lg">
            <Modal.Dialog className="w-full max-w-lg border border-border-default bg-card p-5 text-text-primary shadow-2xl">
              <Modal.Header className="flex items-start justify-between gap-4">
                <div>
                  <Modal.Heading className="text-lg font-semibold text-text-primary">
                    お問い合わせ内容を選択
                  </Modal.Heading>
                  <p className="mt-1 text-xs leading-5 text-text-muted">
                    目的に合うGoogle Formを新しいタブで開きます。
                  </p>
                </div>
                <Button aria-label="閉じる" onPress={() => setOpen(false)} size="sm" variant="ghost">
                  閉じる
                </Button>
              </Modal.Header>

              <Modal.Body className="mt-6 grid gap-3 p-0">
                <ContactOption
                  description="欲しい機能や改善アイデアを運営へ送ります。"
                  href={featureRequestUrl}
                  icon={<Lightbulb aria-hidden className="h-5 w-5" />}
                  onSelect={() => setOpen(false)}
                  unavailableLabel="フォーム準備中"
                  title="新機能を提案する"
                />
                <ContactOption
                  description="不具合の状況や再現手順を運営へ送ります。"
                  href={errorReportUrl}
                  icon={<Bug aria-hidden className="h-5 w-5" />}
                  onSelect={() => setOpen(false)}
                  title="問題を報告する"
                />
              </Modal.Body>
            </Modal.Dialog>
          </Modal.Container>
        </Modal.Backdrop>
      </Modal>
    </>
  )
}

function ContactOption({
  description,
  href,
  icon,
  onSelect,
  title,
  unavailableLabel = "現在利用できません",
}: {
  description: string
  href: string | null
  icon: ReactNode
  onSelect: () => void
  title: string
  unavailableLabel?: string
}) {
  const content = (
    <>
      <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-primary text-text-secondary">
        {icon}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-semibold text-text-primary">{title}</span>
        <span className="mt-1 block text-xs leading-5 text-text-muted">{description}</span>
        {!href && (
          <span className="mt-2 block text-xs font-semibold text-text-secondary">{unavailableLabel}</span>
        )}
      </span>
      {href && <ExternalLink aria-hidden className="h-4 w-4 shrink-0 text-text-muted" />}
    </>
  )

  if (!href) {
    return (
      <div
        aria-disabled="true"
        className="flex items-center gap-3 rounded-lg border border-border-default bg-primary/50 p-4 opacity-70"
      >
        {content}
      </div>
    )
  }

  return (
    <a
      className="group flex items-center gap-3 rounded-lg border border-border-default p-4 transition-colors hover:border-brand/40 hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
      href={href}
      onClick={onSelect}
      rel="noreferrer"
      target="_blank"
    >
      {content}
    </a>
  )
}
