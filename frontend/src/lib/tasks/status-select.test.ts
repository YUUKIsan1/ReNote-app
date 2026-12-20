import assert from "node:assert/strict"
import { test } from "node:test"
import { taskStatusSelectValue } from "./status-select.ts"

const options = [
  { id: "101", key: "todo", name: "未着手", category: "todo", color: "gray", position: 0, canonical_status: "pending" },
  { id: "102", key: "doing", name: "作業中", category: "in_progress", color: "blue", position: 1, canonical_status: "in_progress" },
  { id: "103", key: "done", name: "納品済み", category: "complete", color: "green", position: 2, canonical_status: "approved" },
] as const

test("Project選択肢が無いときは標準ステータスをそのまま使う", () => {
  assert.equal(taskStatusSelectValue({ status: "in_progress", status_option: null }, []), "in_progress")
})

test("Taskの選択肢がProjectにあれば、その選択肢を選ぶ", () => {
  assert.equal(taskStatusSelectValue({ status: "approved", status_option: options[2] }, [...options]), "103")
})

test("status_option が空の進行中Taskを、先頭の「未着手」に見せない", () => {
  // 先頭が選択済みに見えると「未着手」を選んでも change が起きず、変更が保存されない。
  assert.equal(taskStatusSelectValue({ status: "in_progress", status_option: null }, [...options]), "102")
})

test("同じ状態の選択肢が無いときは空にして、どの選択肢も選択済みに見せない", () => {
  assert.equal(taskStatusSelectValue({ status: "failed", status_option: null }, [...options]), "")
})

test("別Projectの選択肢を持つTaskでも、Projectの選択肢から決める", () => {
  const foreign = { ...options[0], id: "999" }
  assert.equal(taskStatusSelectValue({ status: "pending", status_option: foreign }, [...options]), "101")
})


test("古い選択肢のcanonical_statusがTask本体と違うときは、本体の状態から選ぶ", () => {
  assert.equal(taskStatusSelectValue({ status: "in_progress", status_option: options[0] }, [...options]), "102")
})
