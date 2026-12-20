export type ErrorReportContext = {
  message?: string | null
  path?: string | null
  digest?: string | null
}

/** Public Google Form for ReNote error reports (override via env). */
export const DEFAULT_ERROR_REPORT_FORM_URL =
  "https://docs.google.com/forms/d/e/1FAIpQLSf70u3KrN2SJRg_DdZbHxqVhJ9JVEd5Br5jmplwvASHb6gXrA/viewform"

function readEnv(name: string) {
  const value = process.env[name]?.trim()
  return value && value.length > 0 ? value : null
}

export function getErrorReportFormUrl() {
  return readEnv("NEXT_PUBLIC_ERROR_REPORT_FORM_URL") ?? DEFAULT_ERROR_REPORT_FORM_URL
}

export function isErrorReportEnabled() {
  return Boolean(getErrorReportFormUrl())
}

export function buildErrorReportUrl(context: ErrorReportContext = {}) {
  const base = getErrorReportFormUrl()
  if (!base) return null

  let url: URL
  try {
    url = new URL(base)
  } catch {
    return null
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null

  const messageEntry = readEnv("NEXT_PUBLIC_ERROR_REPORT_FORM_ENTRY_MESSAGE")
  const pathEntry = readEnv("NEXT_PUBLIC_ERROR_REPORT_FORM_ENTRY_PATH")
  const digestEntry = readEnv("NEXT_PUBLIC_ERROR_REPORT_FORM_ENTRY_DIGEST")

  if (messageEntry && context.message) {
    url.searchParams.set(`entry.${messageEntry}`, context.message.slice(0, 1500))
  }
  if (pathEntry && context.path) {
    url.searchParams.set(`entry.${pathEntry}`, context.path.slice(0, 500))
  }
  if (digestEntry && context.digest) {
    url.searchParams.set(`entry.${digestEntry}`, context.digest.slice(0, 200))
  }

  if (!url.searchParams.has("usp")) {
    url.searchParams.set("usp", "pp_url")
  }

  return url.toString()
}
