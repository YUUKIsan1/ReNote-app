const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/

export const MEET_EVENT_TITLE = "Meet調整"

export function addMeetCandidate(candidates: string[], date: string) {
  if (!DATE_KEY.test(date) || candidates.includes(date)) return candidates
  return [...candidates, date].sort()
}

export function removeMeetCandidate(candidates: string[], date: string, requiredDate: string) {
  if (date === requiredDate) return candidates
  const next = candidates.filter((item) => item !== date)
  return next.includes(requiredDate) ? next : [...next, requiredDate].sort()
}

export function meetCandidateStarts(candidates: string[], startTime: string) {
  return [...candidates]
    .sort()
    .map((date) => new Date(`${date}T${startTime}:00`))
    .filter((start) => !Number.isNaN(start.getTime()))
    .map((start) => start.toISOString())
}

const CANDIDATE_LABEL_FORMATTER = new Intl.DateTimeFormat("ja-JP", {
  month: "long",
  day: "numeric",
  weekday: "short",
})
const CANDIDATE_TIME_FORMATTER = new Intl.DateTimeFormat("ja-JP", {
  hour: "2-digit",
  minute: "2-digit",
})

export function meetCandidateLabel(iso: string) {
  const start = new Date(iso)
  if (Number.isNaN(start.getTime())) return iso
  return `${CANDIDATE_LABEL_FORMATTER.format(start)} ${CANDIDATE_TIME_FORMATTER.format(start)}`
}

export function meetEventDescription(
  note: string,
  candidates: string[],
  startTime: string,
  durationMinutes: number,
) {
  return [
    note.trim(),
    ...[...candidates].sort().map((item) => `候補: ${item} ${startTime} / ${durationMinutes}分`),
  ]
    .filter(Boolean)
    .join("\n")
}
