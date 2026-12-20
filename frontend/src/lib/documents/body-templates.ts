// Empty headings only; these are content starters, not new Document types.
export const DOCUMENT_BODY_TEMPLATES = [
  { id: 'design', name: '設計シート', body: '## 誰に\n\n## 何を\n\n## どう見せるか\n\n## 前提\n' },
  { id: 'ideas', name: 'アイデアノート', body: '## ネタ\n\n## 確認項目\n' },
  { id: 'style-note', name: 'スタイルノート', body: '## 発信の目的\n\n## 届けたい人\n\n## 口調・言い回し\n\n## 使わない言葉・NG\n\n## 伸びた投稿の共通点\n\n## よく使う形式\n\n## ハッシュタグの方針\n\n## Botの学び（提案）\n' },
] as const

/** Blank lines do not count as content; changed headings and written text do. */
export function documentHeadingTemplate(body: string) {
  const headingLines = (value: string) => value.replace(/\r\n?/g, '\n').split('\n').filter(line => line.trim().length > 0).join('\n')
  const current = headingLines(body)
  return DOCUMENT_BODY_TEMPLATES.find(template => headingLines(template.body) === current)
}
