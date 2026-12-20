import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { describe, it } from "node:test"
import ts from "typescript"

// Execute the component's actual event handler without requiring a browser or
// duplicating its withdrawal flow. Only React state and API boundaries are injected.
const source = ts.createSourceFile(
  "AccountWithdrawalSection.tsx",
  readFileSync(new URL("../../components/settings/AccountWithdrawalSection.tsx", import.meta.url), "utf8"),
  ts.ScriptTarget.Latest,
  true,
  ts.ScriptKind.TSX,
)
let handler: ts.FunctionDeclaration | undefined
function findHandler(node: ts.Node) {
  if (ts.isFunctionDeclaration(node) && node.name?.text === "withdraw") handler = node
  ts.forEachChild(node, findHandler)
}
findHandler(source)
assert.ok(handler, "withdrawal event handler must exist")
const compiledHandler = ts.transpileModule(handler.getText(source), {
  compilerOptions: { target: ts.ScriptTarget.ES2022 },
}).outputText

function fixture({ failDelete = false } = {}) {
  let deleted = false
  let submitting = false
  let error: string | null = null
  const actions: string[] = []
  const withdraw = () => {
    const run = new Function(
      "canWithdraw", "setSubmitting", "setError",
      "deleteAccount", "signOutAndRedirect", "console",
      `${compiledHandler}\nreturn withdraw()`,
    ) as (...args: unknown[]) => Promise<void>
    return run(
      !submitting,
      (value: boolean) => { submitting = value },
      (value: string | null) => { error = value },
      async () => {
        if (failDelete) throw new Error("delete failed")
        actions.push("delete")
        deleted = true
      },
      async () => { actions.push("signout") },
      { error: () => {} },
    )
  }
  return {
    withdraw, actions,
    state: () => ({ deleted, submitting, error }),
  }
}

describe("account withdrawal", () => {
  it("deletes the account then signs out", async () => {
    const f = fixture()
    await f.withdraw()
    assert.deepEqual(f.actions, ["delete", "signout"])
    assert.equal(f.state().deleted, true)
    assert.equal(f.state().error, null)
  })

  it("surfaces a retryable error and does not sign out when the delete fails", async () => {
    const f = fixture({ failDelete: true })
    await f.withdraw()
    assert.deepEqual(f.actions, [], "failed delete must not sign out")
    assert.equal(f.state().deleted, false)
    assert.equal(f.state().submitting, false, "retry must be enabled")
    assert.match(f.state().error ?? "", /退会処理を完了できませんでした/)
  })
})
