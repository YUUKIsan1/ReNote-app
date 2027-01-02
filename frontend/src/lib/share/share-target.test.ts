import assert from "node:assert/strict"
import { test } from "node:test"
import { lockablePath } from "../auth/app-lock/policy.ts"
import { readShareTarget, shareExternalUrl, SHARE_LIMITS } from "./share-target.ts"

const read = (value: Record<string, string> = {}) => readShareTarget(new URLSearchParams(value))
test("share input removes controls, trims and deduplicates whole lines", () => {
  const data = read({ title: "  記事\u0000 ", text: "記事\r\n本文\u007f\nhttps://example.com/read", url: "https://example.com/read" })
  assert.equal(data.title, "記事")
  assert.equal(data.memoText, "記事\n本文\nhttps://example.com/read")
  assert.equal(data.taskTitle, "記事")
  assert.equal(data.externalUrl, "https://example.com/read")
})
test("task title falls back to the first text line, then URL", () => {
  assert.equal(read({ text: "本文\n続き" }).taskTitle, "本文")
  assert.equal(read({ url: "https://example.com/read" }).taskTitle, "https://example.com/read")
  assert.equal(read().memoText, "")
  assert.equal(read().taskTitle, "")
})
test("uses the explicit URL before the first URL in text", () => {
  assert.equal(read({ url: "https://example.com/first", text: "https://example.com/second" }).externalUrl, "https://example.com/first")
  assert.equal(read({ text: "読む https://example.com/read?q=1#part 次 https://example.com/next" }).externalUrl, "https://example.com/read?q=1#part")
  assert.equal(read({ text: "（https://example.com/read）。" }).externalUrl, "https://example.com/read")
})
test("unsafe or credentialed explicit URLs remain text and never become external_url", () => {
  for (const url of ["javascript:alert(1)", "data:text/html,<b>test</b>", "file:///sample", "ftp://example.com/", "https://user:pass@example.com/", "https://user@example.com/", "https://", "//example.com/"]) {
    const data = read({ url, text: "https://example.com/other" })
    assert.equal(data.externalUrl, null, url)
    assert.ok(data.memoText.includes(url), url)
    assert.equal(shareExternalUrl(url), null)
  }
  assert.equal(read({ text: "https://user:pass@example.com/ https://example.com/next" }).externalUrl, null)
})
test("bounds input and warns, without producing a truncated URL target", () => {
  const data = read({ title: "a".repeat(500), text: "b".repeat(20000), url: "https://example.com/" + "c".repeat(4000) })
  assert.equal(data.title.length, SHARE_LIMITS.title)
  assert.equal(data.text.length, SHARE_LIMITS.text)
  assert.equal(data.url.length, SHARE_LIMITS.url)
  assert.equal(data.externalUrl, null)
  assert.equal(data.truncated, true)
  assert.ok(data.memoText.length <= SHARE_LIMITS.memo)
  assert.equal(read({ text: "\n\t\u0001\u0085\u202e " }).memoText, "")
})
test("HTML is ordinary text and line boundaries are retained", () => {
  assert.equal(read({ text: '<img src=x onerror="alert(1)">\n次の行\t本文' }).memoText, '<img src=x onerror="alert(1)">\n次の行\t本文')
})


test("a URL crossing the text limit is validated in full and never saved as another URL", () => {
  const text = "a".repeat(SHARE_LIMITS.text - 50) + " https://example.com/" + "b".repeat(3000)
  assert.equal(read({ text }).externalUrl, null)
})


test("URL already embedded in the body is not appended a second time", () => {
  const text = "読む https://example.com/read を確認する"
  assert.equal(read({ text, url: "https://example.com/read" }).memoText, text)
})


test("share remains inside the actual app-lock boundary", () => {
  assert.equal(lockablePath("/share"), true)
  assert.equal(lockablePath("/share/"), true)
})

test("only overlapping fields are omitted; repeated steps, blanks and indentation survive", () => {
  const text = "出発前\n  施錠確認\n\n帰宅後\n  施錠確認\n\t記録\n\t記録"
  assert.equal(read({ text: text.replaceAll("\n", "\r\n") }).memoText, text)
  assert.equal(read({ title: "出発前", text, url: "https://example.com" }).memoText, text + "\nhttps://example.com")
  assert.equal(read({ title: "確認", text: "  作業\n\n  作業" }).memoText, "確認\n  作業\n\n  作業")
})

test("multiline titles match only a contiguous block of whole lines, preserving repeats", () => {
  const title = "上巻\n下巻"
  for (const text of ["上巻\n下巻\n上巻\n下巻", "序章\n  上巻\n下巻\n\n終章"]) {
    assert.equal(read({ title, text }).memoText, text)
  }
  for (const text of ["上巻\n別章\n下巻", "上巻\n下巻の続き"]) {
    assert.equal(read({ title, text }).memoText, title + "\n" + text)
  }
})

test("share URLs compare complete paths, queries and fragments rather than prefixes", () => {
  const url = "https://example.com/1"
  for (const suffix of ["0", "/", "?a=2", "#section"]) {
    const text = "参照 " + url + suffix
    assert.equal(read({ text, url }).memoText, text + "\n" + url)
  }
  const text = "先に https://example.com/10 次に（https://example.com/1）。"
  assert.equal(read({ text, url }).memoText, text)
})

test("equivalent source URLs are omitted without rewriting the original text", () => {
  const url = "https://example.com/"
  const text = "参照 https://EXAMPLE.com:443"
  assert.equal(read({ text, url }).memoText, text)
  assert.equal(read({ title: "https://example.com", url }).memoText, "https://example.com")
})

test("parentheses and Markdown delimiters stay in the text but outside the shared URL", () => {
  const url = "https://example.com/1"
  for (const text of ["読む (" + url + ")", "[記事](" + url + ")を読む", "(参考 " + url + ")."]) {
    assert.equal(read({ text, url }).memoText, text)
    assert.equal(read({ text }).externalUrl, url)
  }
})

test("balanced URL parentheses survive nested wrappers and adjacent Markdown links", () => {
  const url = "https://example.com/a_(b_(c))"
  for (const text of [url, "((" + url + "))", "[資料](" + url + ")"]) {
    assert.equal(read({ text }).externalUrl, url)
    assert.equal(read({ text, url }).memoText, text)
  }
  const second = "https://example.com/2"
  const text = "[前](" + url + ")[次](" + second + ")"
  assert.equal(read({ text, url: second }).memoText, text)
  assert.equal(read({ text, url: "https://example.com/a_" }).memoText, text + "\nhttps://example.com/a_")
})

test("a closing parenthesis inside an unwrapped URL never turns it into a shorter link", () => {
  const url = "https://example.com/a)b"
  assert.equal(read({ text: "参照 " + url }).externalUrl, url)
  assert.equal(read({ text: "参照 " + url, url: "https://example.com/a" }).memoText, "参照 " + url + "\nhttps://example.com/a")
  assert.equal(read({ text: "https://name)@example.com/" }).externalUrl, null)
})

test("an opening parenthesis on a previous line cannot shorten or duplicate a URL", () => {
  const url = "https://example.com/a)b"
  const title = "半角の開始記号は『(』"
  for (const gap of ["\n\n", "\n \t\n", "\r\n\r\n", "\n", "\u2028", "\u2029"]) {
    const text = title + gap + "参照 " + url
    assert.equal(read({ text }).externalUrl, url)
    assert.equal(read({ text, url }).memoText, text.replaceAll("\r\n", "\n"))
  }
  assert.equal(read({ title, text: "参照 " + url, url }).memoText, title + "\n参照 " + url)
  assert.equal(read({ text: title + "\n\nhttps://name)@example.com/" }).externalUrl, null)
  assert.equal(read({ text: title + "\n\n[資料](https://example.com/a_(b))" }).externalUrl, "https://example.com/a_(b)")
})
