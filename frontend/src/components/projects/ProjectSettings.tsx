"use client"

import { ActionLabel } from "@/components/common/ActionFeedback"
import { useState } from "react"
import { Button } from "@heroui/react/button"
import { Modal } from "@heroui/react/modal"
import { Settings2, Trash2 } from "lucide-react"
import { useConfirmDialog } from "@/components/common/ConfirmDialogProvider"
import { ApiException } from "@/lib/api/client"
import { deleteProject, updateProject } from "@/lib/api/projects"

export function ProjectSettings({
  embedded = false,
  initialName,
  onNameChange,
  projectId,
  triggerLabel = "設定",
}: {
  embedded?: boolean
  initialName: string
  onNameChange: (name: string) => void
  projectId: string
  triggerLabel?: string
}) {
  const confirmDelete = useConfirmDialog()
  const [open, setOpen] = useState(false)
  const [editingName, setEditingName] = useState(false)
  const [name, setName] = useState(initialName)
  const [savedName, setSavedName] = useState(initialName)
  const [saving, setSaving] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  function close() {
    if (saving || deleting) return
    setName(savedName)
    setEditingName(false)
    setError(null)
    setOpen(false)
  }

  async function saveName() {
    const nextName = name.trim()
    if (!nextName || nextName === savedName || saving) return

    setSaving(true)
    setError(null)
    try {
      const project = await updateProject(projectId, { name: nextName })
      setName(project.name)
      setSavedName(project.name)
      setEditingName(false)
      onNameChange(project.name)
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : "プロジェクト名を変更できませんでした")
    } finally {
      setSaving(false)
    }
  }

  async function removeProject() {
    if (deleting) return

    setDeleting(true)
    setError(null)
    try {
      await deleteProject(projectId)
    } catch (deleteError) {
      // A stale detail may outlive deletion or access removal. Leave it without claiming deletion succeeded.
      if (!(deleteError instanceof ApiException && deleteError.status === 404)) {
        setError(deleteError instanceof Error ? deleteError.message : "プロジェクトを削除できませんでした")
        setDeleting(false)
        return
      }
    }
    // Discard the deleted detail and cached route state, then fetch a fresh Project list.
    window.location.replace("/projects")
  }

  async function requestDelete() {
    const confirmed = await confirmDelete({
      title: "プロジェクトを削除しますか？",
      description: `「${savedName}」を削除します。タスク・メモ・ドキュメントは残ります。公開中のテンプレートは削除後もリンクから閲覧・複製できます。「設定」→「アカウント」で公開を停止できます。`,
    })
    if (confirmed) await removeProject()
  }

  const settingsContent = (
    <>
      <div className="rounded-lg border border-border-default bg-primary/30 p-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-xs font-semibold uppercase tracking-wider text-text-muted">プロジェクト名</p>
            <p className="mt-1 truncate text-sm font-semibold text-text-primary">{savedName}</p>
          </div>
          {!editingName && (
            <button
              className="action-secondary shrink-0 action-compact"
              onClick={() => {
                setName(savedName)
                setEditingName(true)
              }}
              type="button"
            >
              変更
            </button>
          )}
        </div>

        {editingName && (
          <form
            className="mt-4"
            onSubmit={(event) => {
              event.preventDefault()
              void saveName()
            }}
          >
            <label className="grid gap-2">
              <span className="text-sm font-semibold text-text-primary">新しい名前</span>
              <input
                className="h-11 rounded-lg border border-border-default bg-primary px-3 text-base text-text-primary outline-none transition-colors placeholder:text-text-muted focus:border-brand/60 sm:text-sm"
                disabled={saving || deleting}
                maxLength={120}
                onChange={(event) => setName(event.target.value)}
                value={name}
              />
            </label>
            <div className="mt-3 flex flex-wrap justify-end gap-2">
              <button
                className="action-secondary"
                disabled={saving || deleting}
                onClick={() => {
                  setName(savedName)
                  setEditingName(false)
                }}
                type="button"
              >
                キャンセル
              </button>
              <button
                aria-busy={saving}
                className="action-primary"
                disabled={saving || deleting || !name.trim() || name.trim() === savedName}
                type="submit"
              >
                <ActionLabel busy={saving} pendingText="保存中…">名前を保存</ActionLabel>
              </button>
            </div>
          </form>
        )}
      </div>

      <div className="mt-5 border-t border-border-default pt-5">
        <h3 className="text-sm font-semibold text-text-primary">プロジェクトを削除</h3>
        <p className="mt-1 text-xs leading-5 text-text-muted">
          タスク・メモ・ドキュメントは残り、このプロジェクトへの所属だけが解除されます。
        </p>

        <Button
          aria-busy={deleting}
          className="action-danger mt-3"
          isDisabled={saving || deleting}
          onPress={() => void requestDelete()}
          variant="ghost"
        >
          <ActionLabel busy={deleting} pendingText="削除中…" icon={<Trash2 aria-hidden className="h-4 w-4" />}>プロジェクトを削除</ActionLabel>
        </Button>
      </div>

      {error && (
        <p className="mt-4 text-sm text-status-failed" role="alert">
          {error}
        </p>
      )}
    </>
  )

  if (embedded) return settingsContent

  return (
    <>
      <button
        className="action-secondary"
        onClick={() => {
          setName(savedName)
          setEditingName(false)
          setError(null)
          setOpen(true)
        }}
        type="button"
      >
        <Settings2 aria-hidden className="h-4 w-4" />
        {triggerLabel}
      </button>

      <Modal
        isOpen={open}
        onOpenChange={(isOpen) => {
          if (!isOpen) close()
        }}
      >
        <Modal.Backdrop className="bg-primary/70 backdrop-blur-sm">
          <Modal.Container className="p-3" placement="center" size="lg">
            <Modal.Dialog className="w-full max-w-lg border border-border-default bg-card p-5 text-text-primary shadow-2xl">
              <Modal.Header className="flex items-start justify-between gap-4">
                <div>
                  <Modal.Heading className="text-lg font-semibold text-text-primary">
                    プロジェクト設定
                  </Modal.Heading>
                  <p className="mt-1 text-xs leading-5 text-text-muted">
                    このプロジェクトの名前と管理方法を変更します。
                  </p>
                </div>
                <Button
                  aria-label="閉じる"
                  className="action-secondary"
                  isDisabled={saving || deleting}
                  onPress={close}
                  size="sm"
                  variant="ghost"
                >
                  閉じる
                </Button>
              </Modal.Header>

              <Modal.Body className="mt-6 p-0">
                {settingsContent}
              </Modal.Body>
            </Modal.Dialog>
          </Modal.Container>
        </Modal.Backdrop>
      </Modal>
    </>
  )
}
