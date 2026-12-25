import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { describe, it } from "node:test"

function readComponent(path: string) {
  return readFileSync(new URL(`../../components/${path}`, import.meta.url), "utf8")
}

describe("Project mobile density user paths", () => {
  it("keeps one primary Task action and moves secondary actions into the mobile overflow", () => {
    const source = readComponent("tasks/TaskListItem.tsx")
    const mobile = source.slice(
      source.indexOf("{/* Mobile: primary actions only */}"),
      source.indexOf("{/* Desktop / tablet: richer layout */}"),
    )

    assert.match(mobile, /className="flex items-start gap-2 sm:hidden"/)
    assert.match(mobile, /aria-label=\{`\$\{task\.title\}: \$\{action\}`\}/)
    assert.match(mobile, /<TaskActionsMenu/)
    assert.doesNotMatch(mobile, /<TaskStatusPicker/)
  })

  it("does not expose the Project name input until the user chooses change", () => {
    const source = readComponent("projects/ProjectSettings.tsx")

    assert.match(source, /!editingName && \(/)
    assert.match(source, /setEditingName\(true\)/)
    assert.match(source, />\s*変更\s*<\/button>/)
    assert.match(source, /\{editingName && \([\s\S]*?<form[\s\S]*?<input/)
  })

  it("keeps Project deletion in the first settings dialog instead of nesting a modal", () => {
    const menu = readComponent("projects/ProjectManageMenu.tsx")
    const settings = readComponent("projects/ProjectSettings.tsx")

    assert.match(menu, /<ProjectSettings embedded/)
    assert.match(settings, /if \(embedded\) return settingsContent/)
    assert.match(settings, /プロジェクトを削除/)
    assert.match(settings, /タスク・メモ・ドキュメントは残り/)
  })

  it("offers edit and confirmed deletion from Project Task rows", () => {
    const item = readComponent("tasks/TaskListItem.tsx")
    const list = readComponent("tasks/WorkListSurface.tsx")

    assert.match(item, /export function TaskActionsMenu/)
    assert.match(item, />\s*編集\s*<\/Link>/)
    assert.match(item, /onDelete\(task\)/)
    assert.match(list, /title: "このタスクを削除しますか？"/)
    assert.match(list, /setTasks\(\(current\) => current\.filter/)
  })

  it("offers the same Task actions on Project board cards", () => {
    const board = readComponent("projects/ProjectBoardClient.tsx")

    assert.match(board, /<TaskActionsMenu/)
    assert.match(board, /editHref=\{taskEditHref\(task\.id\)\}/)
    assert.match(board, /onDelete=\{handleDelete\}/)
    assert.match(board, /tasks: section\.tasks\.filter/)
  })

  it("uses the Project create sheet with a 48px trigger while retaining the global Document entry", () => {
    const shell = readComponent("projects/ProjectShell.tsx")
    const documents = readComponent("documents/DocumentsClient.tsx")
    const sheet = readComponent("projects/ProjectDocumentCreate.tsx")

    assert.match(
      shell,
      /activeTab === "outputs"[\s\S]*?<ProjectDocumentCreate projectId=\{projectId\} \/>/,
    )
    assert.match(sheet, /Drawer.Trigger className="action-primary/)
    const styles = readFileSync(new URL("../../app/globals.css", import.meta.url), "utf8")
    assert.match(styles, /:is\(\.action-primary,[^{]+\{[^}]*\bmin-h-12\b/)
    assert.match(documents, /\{embedded \? null : \([\s\S]*?<DocumentCreateLink/)
  })

  it("shows the outcome as text until the user chooses to edit it", () => {
    const source = readComponent("projects/ProjectShell.tsx")
    const editableOutcome = source.slice(source.indexOf("function EditableOutcome"))

    assert.match(editableOutcome, /if \(!editing\) \{[\s\S]*?<button/)
    assert.match(editableOutcome, /onClick=\{\(\) => \{[\s\S]*?setEditing\(true\)/)
    assert.match(editableOutcome, /return \([\s\S]*?<input[\s\S]*?autoFocus/)
  })

  it("keeps the server and first client render expanded before restoring local preference", () => {
    const source = readComponent("projects/ProjectProgressSummary.tsx")
    const board = readComponent("projects/ProjectBoardClient.tsx")

    assert.match(source, /const \[collapsed, setCollapsed\] = useState\(false\)/)
    assert.match(source, /useEffect\(\(\) => \{[\s\S]*?requestAnimationFrame/)
    assert.match(source, /readProgressSummaryCollapsed\(projectId, window\.localStorage\)/)
    assert.doesNotMatch(source, /useState\(\(\) =>[\s\S]*?localStorage/)
    assert.match(board, /<ProjectProgressSummary[\s\S]*?key=\{projectId\}/)
  })

  it("restores peek focus via a single trigger on the task row article", () => {
    const source = readComponent("tasks/TaskListItem.tsx")

    assert.match(source, /<article[^>]*data-task-peek-trigger=\{task\.id\}/)
    assert.match(source, /<article[^>]*tabIndex=\{-1\}/)
    assert.equal((source.match(/data-task-peek-trigger/g) ?? []).length, 1)
    assert.doesNotMatch(source, /<Link[^>]*data-task-peek-trigger/)
  })

  it("closes the settings dialog on Escape only when it is the topmost dialog", () => {
    const source = readComponent("projects/ProjectManageMenu.tsx")

    assert.match(source, /const dialogRef = useRef<HTMLDivElement>\(null\)/)
    assert.match(source, /document\.querySelectorAll\('\[role="dialog"\], \[role="alertdialog"\]'\)/)
    assert.match(
      source,
      /dialogs\.length > 0 && dialogs\[dialogs\.length - 1\] !== dialogRef\.current\) return\s*\n\s*setOpen\(false\)/,
    )
    assert.match(source, /ref=\{dialogRef\}\s*\n\s*role="dialog"/)
  })

  it("keeps editing and reports the error when the outcome save fails", () => {
    const source = readComponent("projects/ProjectShell.tsx")
    const editableOutcome = source.slice(source.indexOf("function EditableOutcome"))

    assert.match(editableOutcome, /try \{\s*\n\s*await onSave\(next\)\s*\n\s*\} catch \{\s*\n\s*setSaveError\("保存できませんでした。もう一度お試しください。"\)\s*\n\s*return\s*\n\s*\}/)
    assert.match(editableOutcome, /role="alert"/)
    assert.match(editableOutcome, /\{saveError && \([\s\S]*?text-status-failed/)
  })
})
