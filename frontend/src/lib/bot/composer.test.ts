import assert from "node:assert/strict"
import { test } from "node:test"
import { PROMPT_SHORTCUTS, BOT_INSTRUCTION_LIMIT, appendInstruction, replaceInsertedText, referenceLine, instructionReferences, removeReference } from "./composer.ts"

test("prompt additions preserve the input and reject overflow instead of truncating", () => {
  assert.equal(BOT_INSTRUCTION_LIMIT, 1000)
  assert.equal(appendInstruction("調査してください", "Markdownで出力"), "調査してください\n\nMarkdownで出力")
  assert.equal(appendInstruction("a".repeat(1000), "追記"), null)
  assert.equal(appendInstruction("a".repeat(999), ""), "a".repeat(999))
})

test("changing a generated option replaces its text but preserves user edits", () => {
  assert.equal(replaceInsertedText("本文\n\n出力形式：Markdown", "出力形式：Markdown", "出力形式：表"), "本文\n\n出力形式：表")
  assert.equal(replaceInsertedText("出力形式は自分で書き換えました", "出力形式：Markdown", "出力形式：表"), "出力形式は自分で書き換えました\n\n出力形式：表")
  assert.equal(replaceInsertedText("本文\n\n出力形式：表", "出力形式：表", ""), "本文")
  assert.equal(replaceInsertedText("a".repeat(995), "", "トーン：丁寧"), null)
})

test("multiple reference links round-trip as visible instruction text without bodies or extra fields", () => {
  const one = { id: "12", title: "仕様[改訂]\\案\n第二行" }
  const two = { id: "34", title: "比較資料" }
  const text = `要約してください\n\n${referenceLine(one)}\n\n${referenceLine(two)}`
  assert.deepEqual(instructionReferences(text), [{ id: "12", title: "仕様[改訂]\\案 第二行" }, two])
  assert.equal(removeReference(text, "12"), `要約してください\n\n${referenceLine(two)}`)
  assert.equal(instructionReferences(text + `\n${referenceLine(two)}`).length, 2)
  assert.throws(() => referenceLine({ id: "../other", title: "不正" }))
})

test("reference removal does not delete unrelated instructions or edited free text", () => {
  const text = "本文を参照してください /documents/12"
  assert.equal(removeReference(text, "12"), text)
  assert.deepEqual(instructionReferences("参考資料：[不正](https://other.example/12)"), [])
  assert.deepEqual(instructionReferences("参考資料：[不正](/documents/../12)"), [])
  const link = referenceLine({ id: "12", title: "資料" })
  assert.equal(removeReference(`説明文の中の${link}は残す。\n\n${link}`, "12"), `説明文の中の${link}は残す。`)
})

test("audience and exclusions insert editable plain text without truncating an existing prompt", () => {
  for (const [label, text] of [["対象読者・狙い", "対象読者：\n狙い："], ["避けたいこと（NG）", "避けたいこと（NG）："]]) {
    const shortcut = PROMPT_SHORTCUTS.find(item => item.label === label)
    assert.equal(shortcut?.text, text)
    const original = "あ".repeat(1000 - 2 - text.length)
    assert.equal(appendInstruction(original, shortcut!.text), original + "\n\n" + text)
    assert.equal(appendInstruction(original + "い", shortcut!.text), null)
  }
})
