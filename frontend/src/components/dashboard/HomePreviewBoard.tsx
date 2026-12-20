"use client"

import { useEffect, useRef, useState } from "react"
import Link from "next/link"
import { ChevronDown, ChevronUp, MoreHorizontal, Plus, X } from "lucide-react"
import { HomeViewBody } from "@/components/dashboard/HomePreviewCards"
import { useDialogChrome } from "@/lib/home/dialog-chrome"
import {
  HOME_VIEW_CATALOG,
  TODAY_SOURCE_OPTIONS,
  addHomeView,
  canDeleteHomeView,
  catalogViewTypes,
  createHomeView,
  emptyHomeViewConfig,
  moveHomeView,
  readHomeViewConfig,
  removeHomeView,
  writeHomeViewConfig,
  type HomeView,
  type HomeViewConfig,
  type HomeViewType,
  type TodaySource,
} from "@/lib/home/views"
import type { DashboardProject } from "@/types/dashboard"

export function HomePreviewBoard({
  projects,
}: {
  projects: DashboardProject[]
}) {
  const [config, setConfig] = useState<HomeViewConfig>(emptyHomeViewConfig)
  const [loaded, setLoaded] = useState(false)
  const [catalogOpen, setCatalogOpen] = useState(false)
  const [organizing, setOrganizing] = useState(false)
  const [editingViewId, setEditingViewId] = useState<string | null>(null)
  const [saveError, setSaveError] = useState<string | null>(null)

  const activeView = config.views.find((view) => view.id === config.activeViewId) ?? config.views[0] ?? null
  const todayView = config.views.find((view) => view.type === "today") ?? null
  const customViews = config.views.filter((view) => view.type !== "today")

  useEffect(() => {
    queueMicrotask(() => {
      setConfig(readHomeViewConfig() ?? emptyHomeViewConfig())
      setLoaded(true)
    })
  }, [])

  function persist(next: HomeViewConfig): boolean {
    setConfig(next)
    try {
      writeHomeViewConfig(next)
      setSaveError(null)
      return true
    } catch (error) {
      console.error("[home] failed to save views", error)
      setSaveError("ホームの構成を保存できませんでした。")
      return false
    }
  }

  function arrangeHome() {
    setCatalogOpen(true)
  }

  function addView(type: HomeViewType) {
    const nextViews = addHomeView(config.views, type)
    const added = nextViews.find((view) => view.type === type)
    if (!added) return

    const saved = persist({
      activeViewId: added.id,
      views: nextViews,
    })
    if (saved) setCatalogOpen(false)
  }

  function patchView(nextView: HomeView) {
    persist({
      ...config,
      views: config.views.map((view) => (view.id === nextView.id ? nextView : view)),
    })
  }

  function saveView(nextView: HomeView) {
    const nextViews = config.views.map((view) => (view.id === nextView.id ? nextView : view))
    const saved = persist({
      activeViewId: nextView.id,
      views: nextViews,
    })
    if (saved) setEditingViewId(null)
  }

  function deleteView(viewId: string) {
    const remaining = removeHomeView(config.views, viewId)
    persist({
      activeViewId: remaining[0]?.id ?? "",
      views: remaining,
    })
    setEditingViewId(null)
  }

  if (!loaded) {
    return <p className="text-sm text-text-muted">ホームを読み込み中…</p>
  }

  if (config.views.length === 0) {
    return (
      <>
        <EmptyHome onArrange={arrangeHome} />
        {catalogOpen && (
          <HomeViewCatalog
            addedTypes={[]}
            hasProjects={projects.length > 0}
            onAdd={addView}
            onClose={() => setCatalogOpen(false)}
          />
        )}
      </>
    )
  }

  const editingView = config.views.find((view) => view.id === editingViewId) ?? null

  return (
    <>
      <div className="mb-5 flex items-center gap-1.5">
        {todayView && (
          <HomeViewTab
            active={activeView?.id === todayView.id}
            label={todayView.label}
            onSelect={() => persist({ ...config, activeViewId: todayView.id })}
          />
        )}
        <div className="flex min-w-0 flex-1 gap-1.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {customViews.map((view) => (
            <HomeViewTab
              active={activeView?.id === view.id}
              key={view.id}
              label={view.label}
              onSelect={() => persist({ ...config, activeViewId: view.id })}
            />
          ))}
        </div>
        <button
          aria-label="ビューを追加"
          className="grid h-11 w-11 md:h-9 md:w-9 shrink-0 place-items-center rounded-full bg-card text-text-secondary transition-colors hover:bg-hover hover:text-text-primary"
          onClick={() => setCatalogOpen(true)}
          type="button"
        >
          <Plus className="h-4 w-4" />
        </button>
        <button
          aria-label="ホームを整理"
          className="grid h-11 w-11 md:h-9 md:w-9 shrink-0 place-items-center rounded-full bg-card text-text-secondary transition-colors hover:bg-hover hover:text-text-primary"
          onClick={() => setOrganizing(true)}
          type="button"
        >
          <MoreHorizontal className="h-4 w-4" />
        </button>
      </div>

      {saveError && (
        <div className="mb-4 flex items-center justify-between gap-3 rounded-lg border border-status-failed/30 bg-status-failed/10 px-3 py-2 text-sm text-status-failed">
          <p>{saveError}</p>
          <button
            className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center text-xs font-semibold underline md:min-h-0 md:min-w-0"
            onClick={() => persist(config)}
            type="button"
          >
            再試行
          </button>
        </div>
      )}

      {activeView && (
        <HomeViewBody onPatchView={patchView} projects={projects} view={activeView} />
      )}

      {catalogOpen && (
        <HomeViewCatalog
          addedTypes={config.views.map((view) => view.type)}
          hasProjects={projects.length > 0}
          onAdd={addView}
          onClose={() => setCatalogOpen(false)}
        />
      )}

      {organizing && (
        <HomeOrganizeSheet
          views={config.views}
          onClose={() => setOrganizing(false)}
          onEdit={(viewId, views) => {
            persist({ ...config, views })
            setOrganizing(false)
            setEditingViewId(viewId)
          }}
          onSave={(views) => {
            const saved = persist({ ...config, views })
            if (saved) setOrganizing(false)
          }}
        />
      )}

      {editingView && (
        <HomeViewEditor
          saveError={saveError}
          view={editingView}
          onClose={() => setEditingViewId(null)}
          onDelete={() => deleteView(editingView.id)}
          onRetry={() => persist(config)}
          onSave={saveView}
        />
      )}
    </>
  )
}

function EmptyHome({ onArrange }: { onArrange: () => void }) {
  return (
    <div className="rounded-xl border border-border-default bg-card px-5 py-12 text-center sm:px-6">
      <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.16em] text-text-muted">
        ホーム
      </p>
      <h2 className="mt-3 text-lg font-semibold text-text-primary">ホームを整える</h2>
      <p className="mx-auto mt-2 max-w-md text-sm leading-6 text-text-secondary">
        今日使うビューを一つ置きます。ビューを外しても、タスクやプロジェクトは削除されません。
      </p>
      <button
        className="mt-6 inline-flex h-11 items-center justify-center rounded-lg bg-brand px-5 text-sm font-semibold text-brand-foreground transition-colors hover:bg-brand-hover"
        onClick={onArrange}
        type="button"
      >
        ホームを整える
      </button>
    </div>
  )
}

function HomeViewTab({
  active,
  label,
  onSelect,
}: {
  active: boolean
  label: string
  onSelect: () => void
}) {
  return (
    <button
      aria-current={active ? "page" : undefined}
      className={`h-11 shrink-0 rounded-full px-3.5 md:h-9 text-sm font-medium transition-colors ${
        active ? "bg-brand text-brand-foreground" : "bg-card text-text-secondary hover:bg-hover hover:text-text-primary"
      }`}
      onClick={onSelect}
      type="button"
    >
      {label}
    </button>
  )
}

function HomeViewCatalog({
  addedTypes,
  hasProjects,
  onAdd,
  onClose,
}: {
  addedTypes: HomeViewType[]
  hasProjects: boolean
  onAdd: (type: HomeViewType) => void
  onClose: () => void
}) {
  const [selected, setSelected] = useState<HomeViewType | null>(null)
  const dialogRef = useRef<HTMLDivElement>(null)
  const added = new Set(addedTypes)
  const needsProject = selected === "project" && !hasProjects
  const definition = selected && !needsProject ? HOME_VIEW_CATALOG[selected] : null
  useDialogChrome(dialogRef, onClose)

  return (
    <div className="fixed inset-0 z-[70] bg-black/40" onClick={onClose} role="presentation">
      <div
        aria-labelledby="home-view-catalog-title"
        aria-modal="true"
        className="absolute inset-x-0 bottom-0 mx-auto w-full max-w-lg rounded-t-2xl border border-border-default bg-card shadow-2xl sm:bottom-auto sm:top-1/2 sm:-translate-y-1/2 sm:rounded-2xl"
        onClick={(event) => event.stopPropagation()}
        ref={dialogRef}
        role="dialog"
      >
        <div className="flex items-start justify-between gap-3 border-b border-border-default px-5 py-4">
          <div>
            <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.16em] text-text-muted">
              VIEW
            </p>
            <h2 className="mt-1 text-lg font-semibold text-text-primary" id="home-view-catalog-title">
              {needsProject
                ? "先にプロジェクトをつくる"
                : definition
                  ? "この内容で追加しますか？"
                  : "ホームに追加するビュー"}
            </h2>
            {!definition && !needsProject && (
              <p className="mt-1 text-xs leading-5 text-text-muted">
                用途を一つ選びます。「今日」は基準タブとして常に表示されます。
              </p>
            )}
          </div>
          <button
            aria-label="閉じる"
            className="grid h-11 w-11 md:h-9 md:w-9 place-items-center rounded-lg text-text-muted transition-colors hover:bg-hover hover:text-text-primary"
            onClick={onClose}
            type="button"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="max-h-[70vh] overflow-y-auto px-5 py-5">
          {needsProject ? (
            <ProjectRequiredBody onBack={() => setSelected(null)} onClose={onClose} />
          ) : definition ? (
            <div>
              <p className="text-[15px] font-semibold text-text-primary">{definition.title}</p>
              <p className="mt-2 text-sm leading-6 text-text-secondary">{definition.confirm}</p>
              <CatalogPreview type={definition.type} />
              <p className="mt-3 text-xs leading-5 text-text-muted">
                戻る／閉じると、このビューは保存されません。
              </p>
              <div className="mt-6 flex justify-end gap-2">
                <button
                  className="inline-flex h-11 items-center md:h-10 rounded-lg border border-border-default px-4 text-sm font-semibold text-text-secondary transition-colors hover:bg-hover hover:text-text-primary"
                  onClick={() => setSelected(null)}
                  type="button"
                >
                  戻る
                </button>
                <button
                  className="inline-flex h-11 items-center md:h-10 rounded-lg bg-brand px-4 text-sm font-semibold text-brand-foreground transition-colors hover:bg-brand-hover"
                  onClick={() => onAdd(definition.type)}
                  type="button"
                >
                  + この内容で追加
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              {catalogViewTypes(addedTypes).map((type) => {
                const item = HOME_VIEW_CATALOG[type]
                const alreadyAdded = added.has(type)

                return (
                  <button
                    className={`flex w-full items-start gap-3 rounded-xl border p-4 text-left transition-colors ${
                      alreadyAdded
                        ? "cursor-not-allowed border-border-default bg-primary opacity-50"
                        : "border-border-default bg-primary hover:bg-hover"
                    }`}
                    disabled={alreadyAdded}
                    key={type}
                    onClick={() => setSelected(type)}
                    type="button"
                  >
                    <span className="min-w-0">
                      <span className="block text-sm font-semibold text-text-primary">{item.title}</span>
                      <span className="mt-1 block text-xs leading-5 text-text-muted">{item.description}</span>
                      {alreadyAdded && (
                        <span className="mt-2 block text-xs font-semibold text-text-muted">追加済み</span>
                      )}
                    </span>
                  </button>
                )
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

function CatalogPreview({ type }: { type: HomeViewType }) {
  const copy =
    type === "today"
      ? { kicker: "TODAY", title: "今日やるべきタスク", body: "プロジェクト横断で、次の行動を確認します。" }
      : type === "focus"
        ? { kicker: "FOCUS", title: "25分から始める", body: "個人のFocusから集中します。" }
        : type === "project"
          ? { kicker: "プロジェクト", title: "選んだプロジェクトのタスク", body: "着手するタスクから始めます。" }
          : type === "channel"
            ? { kicker: "CHANNEL", title: "仲間と取り組む", body: "Channelの集中状態からFocusを始めます。" }
            : { kicker: "LEARN", title: "学びを形にする", body: "Journalと投稿を見返します。" }

  return (
    <div className="mt-4 rounded-xl border border-border-default bg-primary p-4">
      <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.16em] text-text-muted">
        {copy.kicker}
      </p>
      <p className="mt-2 text-sm font-semibold text-text-primary">{copy.title}</p>
      <p className="mt-1 text-xs leading-5 text-text-muted">{copy.body}</p>
    </div>
  )
}

function ProjectRequiredBody({ onBack, onClose }: { onBack: () => void; onClose: () => void }) {
  return (
    <div>
      <p className="text-sm leading-6 text-text-secondary">
        プロジェクトのタスクから始めるビューです。先にプロジェクトを1つ作ってください。
      </p>
      <div className="mt-6 grid gap-2">
        <Link
          className="inline-flex h-11 items-center justify-center rounded-lg bg-brand px-4 text-sm font-semibold text-brand-foreground transition-colors hover:bg-brand-hover"
          href="/projects"
          onClick={onClose}
        >
          新しいプロジェクトをつくる
        </Link>
        <button
          className="inline-flex h-11 items-center justify-center rounded-lg border border-border-default px-4 text-sm font-semibold text-text-secondary transition-colors hover:bg-hover hover:text-text-primary"
          onClick={onBack}
          type="button"
        >
          今は追加しない
        </button>
      </div>
    </div>
  )
}

function HomeOrganizeSheet({
  onClose,
  onEdit,
  onSave,
  views,
}: {
  onClose: () => void
  onEdit: (viewId: string, views: HomeView[]) => void
  onSave: (views: HomeView[]) => void
  views: HomeView[]
}) {
  const [draft, setDraft] = useState(views)
  const dialogRef = useRef<HTMLDivElement>(null)
  const customViews = draft.filter((view) => view.type !== "today")
  useDialogChrome(dialogRef, onClose)

  return (
    <div className="fixed inset-0 z-[70] bg-black/40" onClick={onClose} role="presentation">
      <div
        aria-labelledby="home-organize-title"
        aria-modal="true"
        className="absolute inset-x-0 bottom-0 mx-auto w-full max-w-lg rounded-t-2xl border border-border-default bg-card shadow-2xl sm:bottom-auto sm:top-1/2 sm:-translate-y-1/2 sm:rounded-2xl"
        onClick={(event) => event.stopPropagation()}
        ref={dialogRef}
        role="dialog"
      >
        <div className="flex items-start justify-between gap-3 border-b border-border-default px-5 py-4">
          <div>
            <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.16em] text-text-muted">
              ホーム
            </p>
            <h2 className="mt-1 text-lg font-semibold text-text-primary" id="home-organize-title">
              ホームを整理
            </h2>
            <p className="mt-1 text-xs leading-5 text-text-muted">
              「今日」は先頭に固定です。カスタムビューの順番と編集だけをここで変えます。
            </p>
          </div>
          <button
            aria-label="閉じる"
            className="grid h-11 w-11 md:h-9 md:w-9 place-items-center rounded-lg text-text-muted transition-colors hover:bg-hover hover:text-text-primary"
            onClick={onClose}
            type="button"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="max-h-[70vh] space-y-3 overflow-y-auto px-5 py-5">
          {draft
            .filter((view) => view.type === "today")
            .map((view) => (
              <div
                className="flex items-center justify-between gap-3 rounded-xl border border-border-default bg-primary px-4 py-3"
                key={view.id}
              >
                <div>
                  <p className="text-sm font-semibold text-text-primary">{view.label}</p>
                  <p className="mt-0.5 text-xs text-text-muted">先頭固定</p>
                </div>
                <button
                  className="inline-flex min-h-11 min-w-11 items-center justify-center text-xs font-semibold text-text-secondary hover:text-text-primary md:min-h-0 md:min-w-0"
                  onClick={() => onEdit(view.id, draft)}
                  type="button"
                >
                  編集
                </button>
              </div>
            ))}

          {customViews.map((view, index) => (
            <div
              className="flex items-center gap-2 rounded-xl border border-border-default bg-primary p-3"
              key={view.id}
            >
              <div className="flex flex-col gap-1">
                <button
                  aria-label={`${view.label}を左へ`}
                  className="grid h-11 w-11 md:h-8 md:w-8 place-items-center rounded-md text-text-secondary hover:bg-hover disabled:opacity-40"
                  disabled={index === 0}
                  onClick={() => setDraft(moveHomeView(draft, view.id, -1))}
                  type="button"
                >
                  <ChevronUp className="h-4 w-4" />
                </button>
                <button
                  aria-label={`${view.label}を右へ`}
                  className="grid h-11 w-11 md:h-8 md:w-8 place-items-center rounded-md text-text-secondary hover:bg-hover disabled:opacity-40"
                  disabled={index === customViews.length - 1}
                  onClick={() => setDraft(moveHomeView(draft, view.id, 1))}
                  type="button"
                >
                  <ChevronDown className="h-4 w-4" />
                </button>
              </div>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-semibold text-text-primary">{view.label}</p>
                <p className="mt-0.5 text-xs text-text-muted">{HOME_VIEW_CATALOG[view.type].title}</p>
              </div>
              <button
                className="inline-flex min-h-11 min-w-11 items-center justify-center text-xs font-semibold text-text-secondary hover:text-text-primary md:min-h-0 md:min-w-0"
                onClick={() => onEdit(view.id, draft)}
                type="button"
              >
                編集
              </button>
            </div>
          ))}
        </div>
        <div className="flex justify-end gap-2 border-t border-border-default px-5 py-4">
          <button
            className="inline-flex h-11 items-center md:h-10 rounded-lg border border-border-default px-4 text-sm font-semibold text-text-secondary hover:bg-hover hover:text-text-primary"
            onClick={onClose}
            type="button"
          >
            取り消し
          </button>
          <button
            className="inline-flex h-11 items-center md:h-10 rounded-lg bg-brand px-4 text-sm font-semibold text-brand-foreground hover:bg-brand-hover"
            onClick={() => onSave(draft)}
            type="button"
          >
            完了
          </button>
        </div>
      </div>
    </div>
  )
}

function HomeViewEditor({
  onClose,
  onDelete,
  onRetry,
  onSave,
  saveError,
  view,
}: {
  onClose: () => void
  onDelete: () => void
  onRetry: () => void
  onSave: (view: HomeView) => void
  saveError: string | null
  view: HomeView
}) {
  const [draft, setDraft] = useState<HomeView>(view)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const dialogRef = useRef<HTMLElement>(null)
  const canDelete = canDeleteHomeView(view)
  useDialogChrome(dialogRef, () => {
    if (confirmDelete) setConfirmDelete(false)
    else onClose()
  })

  function toggleSource(source: TodaySource) {
    setDraft((current) => {
      const selected = current.todaySources.includes(source)
        ? current.todaySources.filter((item) => item !== source)
        : [...current.todaySources, source]
      return {
        ...current,
        todaySources: selected.length > 0 ? selected : current.todaySources,
      }
    })
  }

  return (
    <div className="fixed inset-0 z-[70] bg-black/40">
      <aside
        aria-modal="true"
        className="absolute right-0 top-0 flex h-full w-full max-w-[430px] flex-col border-l border-border-default bg-sidebar-bg shadow-2xl shadow-black/50"
        ref={dialogRef}
        role="dialog"
      >
        <div className="flex items-center justify-between border-b border-border-default px-6 py-5">
          <div>
            <p className="text-[10px] font-semibold uppercase tracking-[0.18em] text-text-muted">VIEW</p>
            <h2 className="mt-1 text-lg font-semibold text-text-primary">
              {confirmDelete ? "このビューを外しますか？" : "ビューを編集"}
            </h2>
          </div>
          <button
            aria-label="閉じる"
            className="grid h-11 w-11 md:h-8 md:w-8 place-items-center rounded-md text-text-muted transition-colors hover:bg-hover hover:text-text-primary"
            onClick={onClose}
            type="button"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-6 py-6">
          {confirmDelete ? (
            <p className="text-sm leading-6 text-text-secondary">
              ホームから「{view.label}」を外します。タスク / プロジェクト / Focus は削除されません。
            </p>
          ) : (
            <>
              <label className="grid gap-2">
                <span className="text-sm font-semibold text-text-primary">ビュー名</span>
                <input
                  className="h-11 rounded-lg border border-border-default bg-primary px-4 text-sm text-text-primary outline-none transition-colors placeholder:text-text-muted focus:border-brand/60"
                  onChange={(event) => setDraft((current) => ({ ...current, label: event.target.value }))}
                  type="text"
                  value={draft.label}
                />
              </label>

              {view.type === "today" && (
                <div className="mt-7">
                  <p className="text-sm font-semibold text-text-primary">今日タブの表示</p>
                  <label className="mt-4 grid gap-2">
                    <span className="text-xs font-semibold text-text-secondary">表示件数</span>
                    <select
                      className="h-11 rounded-lg border border-border-default bg-primary px-3 text-sm text-text-primary outline-none focus:border-brand/60"
                      onChange={(event) =>
                        setDraft((current) => ({ ...current, todayLimit: Number(event.target.value) }))
                      }
                      value={draft.todayLimit}
                    >
                      <option value={1}>1件</option>
                      <option value={2}>2件</option>
                      <option value={3}>3件</option>
                      <option value={4}>4件</option>
                      <option value={5}>5件</option>
                    </select>
                  </label>
                  <fieldset className="mt-4">
                    <legend className="text-xs font-semibold text-text-secondary">参照するタスク</legend>
                    <div className="mt-2 space-y-2">
                      {TODAY_SOURCE_OPTIONS.map((source) => (
                        <label
                          className="flex items-start gap-3 rounded-lg border border-border-default bg-primary p-3 text-sm text-text-primary"
                          key={source.id}
                        >
                          <input
                            checked={draft.todaySources.includes(source.id)}
                            className="mt-0.5 h-4 w-4 accent-brand"
                            onChange={() => toggleSource(source.id)}
                            type="checkbox"
                          />
                          {source.label}
                        </label>
                      ))}
                    </div>
                  </fieldset>
                </div>
              )}
            </>
          )}
        </div>

        <div className="border-t border-border-default px-6 py-5">
          {saveError && (
            <div className="mb-3 flex items-center justify-between gap-3 text-sm text-status-failed">
              <p>{saveError}</p>
              <button className="text-xs font-semibold underline" onClick={onRetry} type="button">
                再試行
              </button>
            </div>
          )}
          {confirmDelete ? (
            <div className="flex justify-end gap-2">
              <button
                className="inline-flex h-11 items-center md:h-10 rounded-lg border border-border-default px-4 text-sm font-semibold text-text-secondary hover:bg-hover hover:text-text-primary"
                onClick={() => setConfirmDelete(false)}
                type="button"
              >
                取り消し
              </button>
              <button
                className="inline-flex h-11 items-center md:h-10 rounded-lg border border-status-failed/30 px-4 text-sm font-semibold text-status-failed hover:bg-status-failed/10"
                onClick={onDelete}
                type="button"
              >
                外す
              </button>
            </div>
          ) : (
            <div className="flex items-center justify-between gap-3">
              <div>
                {canDelete && (
                  <button
                    className="text-sm font-semibold text-status-failed hover:underline"
                    onClick={() => setConfirmDelete(true)}
                    type="button"
                  >
                    このビューを外す
                  </button>
                )}
              </div>
              <div className="flex gap-2">
                <button
                  className="inline-flex h-11 items-center md:h-10 rounded-lg border border-border-default px-4 text-sm font-semibold text-text-secondary hover:bg-hover hover:text-text-primary"
                  onClick={onClose}
                  type="button"
                >
                  取り消し
                </button>
                <button
                  className="inline-flex h-11 items-center md:h-10 rounded-lg bg-brand px-4 text-sm font-semibold text-brand-foreground hover:bg-brand-hover"
                  onClick={() =>
                    onSave({
                      ...draft,
                      label: draft.label.trim() || createHomeView(view.type).label,
                    })
                  }
                  type="button"
                >
                  保存
                </button>
              </div>
            </div>
          )}
        </div>
      </aside>
    </div>
  )
}
