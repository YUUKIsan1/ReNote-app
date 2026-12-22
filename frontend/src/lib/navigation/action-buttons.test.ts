import assert from "node:assert/strict"
import { readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { it } from "node:test"
import { fileURLToPath } from "node:url"
import ts from "typescript"

const src = fileURLToPath(new URL("../../", import.meta.url))

it("keeps the same touch height, typography and semantic colors across action variants", () => {
  const css = readFileSync(join(src, "app/globals.css"), "utf8")
  assert.match(css, /:is\(\.action-primary, \.action-secondary, \.action-danger\)\s*\{[^}]*min-h-12[^}]*md:min-h-10/)
  assert.match(css, /:is\(\.action-primary,[^{]+\{[^}]*text-sm font-semibold/)
  assert.match(css, /\.action-primary, \.action-icon-primary\s*\{[^}]*bg-brand text-brand-foreground/)
  assert.match(css, /\.action-secondary\s*\{[^}]*bg-card text-text-secondary/)
  assert.match(css, /\.action-danger\s*\{[^}]*text-status-failed/)
  assert.match(css, /\.action-icon-danger\)\s*\{[^}]*size-11[^}]*md:size-9/)
})

// Audit direct button labels, including conditional text. Don't treat nested
// content (e.g. a notification card containing a menu) as the button label.
it("uses shared styles for save, cancel and destructive actions throughout the app", () => {
  const violations: string[] = []
  for (const file of readdirSync(src, { recursive: true })) {
    if (!file.endsWith(".tsx")) continue
    const source = ts.createSourceFile(file, readFileSync(join(src, file), "utf8"), ts.ScriptTarget.Latest, true)
    function visit(node: ts.Node) {
      if (ts.isJsxElement(node)) {
        const tag = node.openingElement
        if (["button", "Button", "Link", "a"].includes(tag.tagName.getText(source))) {
          const attribute = (name: string) => tag.attributes.properties.find(
            (p): p is ts.JsxAttribute => ts.isJsxAttribute(p) && p.name.getText(source) === name,
          )?.initializer?.getText(source) ?? ""
          const label = node.children.flatMap(c =>
            ts.isJsxElement(c) && c.openingElement.tagName.getText(source) === "ActionLabel"
              ? [...c.children] : [c],
          ).filter(c => ts.isJsxText(c) || ts.isJsxExpression(c))
            .map(c => c.getText(source)).join("") + attribute("aria-label")
          const classes = attribute("className")
          const required = /削除|破棄|退会する|取り消す|申し込みをキャンセル/.test(label)
            ? /action-(?:menu-|icon-)?danger\b/
            : /キャンセル|取り消し|やめる/.test(label)
              ? /action-secondary\b|\bSHEET_BUTTON\b/
              : /保存(?!先)/.test(label) ? /action-primary\b|\bSHEET_PRIMARY_BUTTON\b/ : null
          if (required && !required.test(classes)) {
            violations.push(file + " line " + (source.getLineAndCharacterOfPosition(tag.getStart(source)).line + 1))
          }
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(source)
  }
  assert.deepEqual(violations, [])
})
