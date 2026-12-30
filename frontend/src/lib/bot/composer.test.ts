import assert from "node:assert/strict"
import { test } from "node:test"
import { PROMPT_SHORTCUTS, BOT_INSTRUCTION_LIMIT, appendInstruction } from "./composer.ts"
import { referenceLine, stripReferenceLines } from "../../../../shared/bot-references.ts"

test("prompt additions preserve the input and reject overflow instead of truncating", () => {
  assert.equal(BOT_INSTRUCTION_LIMIT, 1000)
  assert.equal(appendInstruction("調査してください", "Markdownで出力"), "調査してください\n\nMarkdownで出力")
  assert.equal(appendInstruction("a".repeat(1000), "追記"), null)
  assert.equal(appendInstruction("a".repeat(999), ""), "a".repeat(999))
})

test("reissuing strips legacy references with escaped titles, whitespace and duplicate links", () => {
  const one = referenceLine({ id: "12", title: "仕様[改訂]\\案\n第二行" })
  const two = referenceLine({ id: "34", title: "比較資料" })
  assert.equal(stripReferenceLines(`要約してください\n\n${one}\n\n${two}\n${two}  `), "要約してください")
  assert.throws(() => referenceLine({ id: "../other", title: "不正" }))
})

test("reissuing keeps prose with document paths and inline links", () => {
  const text = "本文を参照してください /documents/12"
  assert.equal(stripReferenceLines(text), text)
  const link = referenceLine({ id: "12", title: "資料" })
  assert.equal(stripReferenceLines(`説明文の中の${link}は残す。\n\n${link}`), `説明文の中の${link}は残す。`)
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

test("only old attachment markup is stripped, never the author's reference limits", () => {
  const rule = "参考資料：[前稿]のみ参照可。他の資料は使わない"
  const prompt = "要約して\n" + rule
  const link = referenceLine({ id: "18", title: "内部[資料]\\草稿" })
  assert.equal(stripReferenceLines(prompt), prompt)
  assert.equal(stripReferenceLines(prompt + "  "), prompt + "  ")
  assert.equal(stripReferenceLines(`${prompt}\r\n  ${link}  `), prompt)
  for (const fragment of ["参考資料：[旧名", "参考資料：[旧名]", "参考資料：[旧名](/do", link.slice(0, -1)]) {
    assert.equal(stripReferenceLines(prompt + "\n" + fragment), prompt)
  }
})
