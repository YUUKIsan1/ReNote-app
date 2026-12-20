const ADSENSE_RECORD_PATTERN = /^google\.com, pub-\d+, DIRECT, f08c47fec0942fa0$/

export function validAdsTxtRecord(value: string | null | undefined) {
  if (!value || value.includes("\n") || value.includes("\r")) return null

  const record = value.trim()
  return ADSENSE_RECORD_PATTERN.test(record) ? record : null
}
