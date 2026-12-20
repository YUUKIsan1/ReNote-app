// Persisted in bot_requests.instruction. Keep older separators readable if the format changes.
const NOTE_SEPARATOR = "\n\n本人の一言：\n"

export function appendOvernightNote(template: string, note?: string): string {
  return note ? template + NOTE_SEPARATOR + note : template
}

export function readOvernightNote(instruction: string): string {
  const start = instruction.indexOf(NOTE_SEPARATOR)
  return start < 0 ? "" : instruction.slice(start + NOTE_SEPARATOR.length)
}
