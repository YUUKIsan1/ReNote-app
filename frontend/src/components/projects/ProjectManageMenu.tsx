"use client"

import { useEffect, useId, useRef, useState } from "react"
import { Link2, Settings2, X } from "lucide-react"
import { TemplateEditor } from "@/components/templates/TemplateEditor"
import { ProjectSettings } from "@/components/projects/ProjectSettings"
import { ProjectStatusSettings } from "@/components/projects/ProjectStatusSettings"

export function ProjectManageMenu({
  canManageInvite,
  displayName,
  onNameChange,
  onInvite,
  projectId,
}: {
  canManageInvite: boolean
  displayName: string
  onNameChange: (name: string) => void
  onInvite: () => void
  projectId: string
}) {
  const [publishing, setPublishing] = useState(false)
  const [open, setOpen] = useState(false)
  const dialogRef = useRef<HTMLDivElement>(null)
  const menuId = useId()

  useEffect(() => {
    if (!open) return

    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape") return
      const dialogs = document.querySelectorAll('[role="dialog"], [role="alertdialog"]')
      if (dialogs.length > 0 && dialogs[dialogs.length - 1] !== dialogRef.current) return
      setOpen(false)
    }

    window.addEventListener("keydown", onKeyDown)
    return () => {
      window.removeEventListener("keydown", onKeyDown)
    }
  }, [open])

  if (!canManageInvite) return null

  return (
    <div className="relative">
      <button
        aria-controls={menuId}
        aria-expanded={open}
        aria-haspopup="dialog"
        className="action-secondary shrink-0"
        onClick={() => setOpen((current) => !current)}
        type="button"
      >
        <Settings2 aria-hidden className="h-4 w-4" />
        設定
      </button>
      {publishing && <TemplateEditor key={projectId} projectId={projectId} name={displayName} close={() => setPublishing(false)} />}
      {open && (
        <div
          aria-labelledby={`${menuId}-title`}
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-end justify-center bg-primary/70 p-3 backdrop-blur-sm sm:items-center"
          onClick={() => setOpen(false)}
          ref={dialogRef}
          role="dialog"
        >
          <section
            className="max-h-[90dvh] w-full max-w-lg overflow-y-auto overscroll-contain rounded-xl border border-border-default bg-card p-5 shadow-2xl"
            id={menuId}
            onClick={(event) => event.stopPropagation()}
            onMouseDown={(event) => event.stopPropagation()}
          >
            <header className="flex items-start justify-between gap-4">
              <div>
                <h2 className="text-lg font-semibold text-text-primary" id={`${menuId}-title`}>
                  プロジェクト設定
                </h2>
                <p className="mt-1 text-xs leading-5 text-text-muted">名前・ステータス・招待を管理できます。</p>
              </div>
              <button
                aria-label="閉じる"
                className="action-icon shrink-0"
                onClick={() => setOpen(false)}
                type="button"
              >
                <X aria-hidden className="h-4 w-4" />
              </button>
            </header>

            <div className="mt-5 space-y-3">
              <button className="action-secondary w-full" type="button" onClick={() => {
                setOpen(false)
                setPublishing(true)
              }}>
                テンプレートとして公開
              </button>
              <ProjectSettings embedded initialName={displayName} onNameChange={onNameChange} projectId={projectId} />

              <section className="rounded-lg border border-border-default bg-primary/40 p-3">
                <h3 className="text-sm font-semibold text-text-primary">ステータス</h3>
                <p className="mt-1 text-xs text-text-muted">レーン用のステータス名・色・並びを管理します。</p>
                <div className="mt-3 [&>button]:w-full [&>button]:justify-start">
                  <ProjectStatusSettings projectId={projectId} />
                </div>
              </section>

              <section className="rounded-lg border border-border-default bg-primary/40 p-3">
                <h3 className="text-sm font-semibold text-text-primary">招待</h3>
                <p className="mt-1 text-xs text-text-muted">共同編集者向けの招待リンクをコピーします。</p>
                <button
                  className="action-secondary mt-3 w-full"
                  onClick={() => {
                    setOpen(false)
                    onInvite()
                  }}
                  type="button"
                >
                  <Link2 aria-hidden className="h-4 w-4" />
                  招待リンクをコピー
                </button>
              </section>
            </div>
          </section>
        </div>
      )}
    </div>
  )
}
