"use client"

import Link from "next/link"
import { useState } from "react"
import { Drawer } from "@heroui/react/drawer"
import { ArrowRight, FileText, Plus, Table2 } from "lucide-react"
import { documentCreateHref } from "@/lib/documents/document-create"

import { SheetCreateLink } from "@/components/sheets/SheetCreateLink"

export function ProjectDocumentCreate({ projectId }: { projectId: string }) {
  const [open, setOpen] = useState(false)
  return <Drawer isOpen={open} onOpenChange={setOpen}>
    <Drawer.Trigger className="inline-flex min-h-12 items-center justify-center gap-2 rounded-lg bg-brand px-4 text-sm font-semibold text-brand-foreground hover:bg-brand-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"><Plus aria-hidden className="h-4 w-4" />新規作成</Drawer.Trigger>
    <Drawer.Backdrop className="bg-primary/70 backdrop-blur-sm">
      <Drawer.Content placement="bottom" className="mx-auto w-full max-w-lg">
        <Drawer.Dialog className="rounded-t-lg border border-border-default bg-card p-4 pb-[max(1rem,env(safe-area-inset-bottom))] text-text-primary md:mb-6 md:rounded-lg">
          <Drawer.Handle />
          <Drawer.Header className="py-4 text-center"><Drawer.Heading className="text-lg font-semibold">新規作成</Drawer.Heading><p className="mt-2 text-sm text-text-secondary">作成するアイテムを選択</p></Drawer.Header>
          <Drawer.Body className="space-y-3 p-0"><Link className="flex min-h-16 items-center gap-3 rounded-lg border border-border-default bg-primary p-4 hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40" href={documentCreateHref(projectId, true)}><FileText aria-hidden className="h-6 w-6 shrink-0 text-brand" /><span className="min-w-0 flex-1"><span className="block text-base font-semibold">ページ</span><span className="mt-1 block text-sm text-text-secondary">新しいドキュメントを作成</span></span><ArrowRight aria-hidden className="h-5 w-5 text-text-muted" /></Link><SheetCreateLink projectId={projectId} returnToProject className="flex min-h-16 items-center gap-3 rounded-lg border border-border-default bg-primary p-4 hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"><Table2 aria-hidden className="h-6 w-6 shrink-0 text-brand" /><span className="min-w-0 flex-1"><span className="block text-base font-semibold">スプシ</span><span className="mt-1 block text-sm text-text-secondary">行と列で進捗や素材を管理</span></span><ArrowRight aria-hidden className="h-5 w-5 text-text-muted" /></SheetCreateLink></Drawer.Body>
          <Drawer.Footer className="px-0 pb-0 pt-4"><button className="min-h-12 w-full rounded-lg border border-border-default bg-primary px-4 text-sm font-medium text-text-secondary hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40" onClick={() => setOpen(false)} type="button">キャンセル</button></Drawer.Footer>
        </Drawer.Dialog>
      </Drawer.Content>
    </Drawer.Backdrop>
  </Drawer>
}
