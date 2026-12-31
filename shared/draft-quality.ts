// Each (rule, verdict) pair is a reason code. No prompt, generated text or excerpt.
export const draftReasons = {
  required: ["必須語", "指定の語が入っています", "指定の語が不足しています"],
  forbidden: ["禁止語", "禁止された語はありません", "禁止された語が含まれています"],
  date: ["日時", "指定された日時があります", "指定された日時を確認できません"],
  heading: ["見出し", "指定の形式に合っています", "見出しの指定を確認してください"],
  list: ["箇条書き", "指定の形式に合っています", "箇条書きの指定を確認してください"],
  length: ["文字数", "指定の範囲内です", "指定の文字数から外れています"],
  preserve: ["前稿との差分", "指定箇所が保たれています", "前稿から変更された指定箇所があります"],
  style: ["文体の目安", "スタイルノートに近い表現です", "スタイルノートと表現が異なる可能性があります"],
  sources: ["出典との整合の目安", "抜粋との明らかな矛盾は見当たりません", "抜粋と矛盾する可能性があります"],
} as const

export type Rule = keyof typeof draftReasons
export type Assessments = Partial<Record<Rule, "ok" | "attention" | "unchecked">>
export type DraftCheck = { usage_limited?: boolean; usage_day?: string; state: "pending" | "done" | "failed"; items: Assessments }

export function checkEntries(check?: DraftCheck) {
  if (check?.state !== "done") return []
  return (Object.keys(draftReasons) as Rule[]).flatMap(key => {
    const verdict = check.items[key]
    if (!verdict) return []
    const [label, ok, attention] = draftReasons[key]
    return [{ label, verdict, reason: verdict === "ok" ? ok : verdict === "attention" ? attention : "未点検" }]
  })
}

export function correctionNote(check?: DraftCheck) {
  const notes = checkEntries(check).filter(item => item.verdict === "attention").map(item => item.label)
  return notes.length ? `前回の参照条件を守り、${notes.join("・")}を見直してください。` : ""
}
