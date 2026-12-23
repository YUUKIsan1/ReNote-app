export type BotRequestSource = { kind: "task" | "document"; id: string; label: string }
const idPattern = /^[1-9][0-9]{0,18}$/
function validId(value: string | null | undefined): value is string {
  return Boolean(value && idPattern.test(value) && BigInt(value) <= BigInt("9223372036854775807"))
}

/** Only explicit private detail routes are context; IDs still pass the owner preview before saving. */
export function botRequestSourceFromLocation(pathname: string, search: string): BotRequestSource | null {
  const task = new URLSearchParams(search).get("task")
  if (validId(task)) return { kind: "task", id: task, label: "表示中のタスク" }
  const params = new URLSearchParams(search)
  const popupDocument = params.get("doc")
  if (validId(popupDocument)) return { kind: "document", id: popupDocument, label: "表示中のドキュメント" }
  const project = pathname.match(/^\/projects\/([^/]+)\/?$/)
  if (project && validId(project[1]) && params.get("view") === "documents" && params.getAll("document").length === 1) {
    const document = params.get("document")
    if (validId(document)) return { kind: "document", id: document, label: "表示中のドキュメント" }
  }
  const match = pathname.match(/^\/(tasks|documents)\/([^/]+)\/?$/)
  if (!match || !validId(match[2])) return null
  return { kind: match[1] === "tasks" ? "task" : "document", id: match[2], label: match[1] === "tasks" ? "表示中のタスク" : "表示中のドキュメント" }
}

/** A popup or the direct Task page stays put; result and settings links open beside it. */
export function botRequestKeepsTaskOpen(pathname: string, hasTaskDialog: boolean): boolean {
  if (hasTaskDialog) return true
  const match = pathname.match(/^\/tasks\/([^/]+)\/?$/)
  return Boolean(match && validId(match[1]))
}
