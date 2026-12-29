// Persisted in bot_requests.instruction. Keep older separators readable if the format changes.
const NOTE_SEPARATOR = "\n\n本人の一言：\n"

export function appendOvernightNote(template: string, note?: string): string {
  return note ? template + NOTE_SEPARATOR + note : template
}

export function readOvernightNote(instruction: string): string {
  const start = instruction.indexOf(NOTE_SEPARATOR)
  return start < 0 ? "" : instruction.slice(start + NOTE_SEPARATOR.length)
}

// Freeze the complete v1 input to the fingerprint, even when the current instructions change.
export const LEGACY_OVERNIGHT_INSTRUCTION = [
  "【朝までの制作パック】この対象（添付の本文）をもとに、次をDocument下書き1件にまとめてください。",
  "1. ネタ案を3つ（各1行＋狙い）",
  "2. いちばん良い案の台本（冒頭3秒のフック／本編／締め）",
  "3. キャプション案を2つ、ハッシュタグ10個以内",
  "4. 撮影リスト（カット・画角・小物・秒数の表）。ショットリストのシートがあれば行も追加",
  "最初に get_style_note が使えるなら読み、口調とNGを守ってください。学びは許可済みの append_document_section でスタイルノートに「Botの学び（提案）」として追記し、上書きしないでください。使えないtoolは飛ばし、公開・承認はしないでください。",
].join("\n")

export const OVERNIGHT_INSTRUCTION = [
  "【朝までの制作パック】この対象（添付の本文）をもとに、次をDocument下書き1件にまとめてください。",
  "1. ネタ案を3つ（各1行＋狙い）",
  "2. いちばん良い案の台本（冒頭3秒のフック／本編／締め）",
  "3. キャプション案を2つ、ハッシュタグ10個以内",
  "4. 撮影リスト（カット・画角・小物・秒数の表）。ショットリストのシートがあれば行も追加",
  "本人の一言や修正指示の参照範囲を優先し、許可範囲内でのみ、使える場合は get_style_note で口調とNGを確認してください。学びの追記も許可範囲内でのみ append_document_section で「Botの学び（提案）」として行い、上書きや公開・承認はしないでください。",
].join("\n")

// A heading alone may be part of the owner's instructions. Only remove a whole
// stored template at the original prompt boundary, preserving every correction.
export function splitOvernightInstruction(text: string) {
  for (const template of [OVERNIGHT_INSTRUCTION, LEGACY_OVERNIGHT_INSTRUCTION]) {
    const redo = text.startsWith("やり直し：")
    const boundary = redo ? text.indexOf("\n\n" + template) : 0
    if (boundary < 0) continue
    const original = text.slice(redo ? boundary + 2 : 0)
    if (original === template || original.startsWith(template + NOTE_SEPARATOR)) {
      return { corrections: text.slice(0, boundary), note: readOvernightNote(original) }
    }
  }
  return null
}
