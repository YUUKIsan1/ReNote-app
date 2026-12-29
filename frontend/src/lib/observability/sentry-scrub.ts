// Sentry に送る前に個人情報・本文を落とす。テストは sentry-scrub.test.ts。
// 方針: 送るのは「どの画面で・どんな種類のエラーが・どこで起きたか」だけ。

type Json = Record<string, unknown>

const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi
const BEARER = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi
// provider access/refresh/code format; underscore-separated random segments evade generic token patterns.
const BOT_CREDENTIAL = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:[A-Za-z0-9_-]{16,128}:[A-Za-z0-9_-]{16,256}\b/gi
const JWT = /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g
const LONG_SECRETISH = /\b(?:sk|pk|rk|key|token)[-_][A-Za-z0-9]{12,}\b/gi
// Project / Channel / Calendar 招待は接頭辞のない 24 文字 Base58。パスにも本文にも残さない。
const BARE_TOKEN = /[1-9A-HJ-NP-Za-km-z]{20,}/g
const MAX_TEXT = 300

// 画面の動的部分。一覧にないパスはそのまま送らない（/[unlisted]）。
const STATIC_PATHS = new Set([
  "/", "/~offline", "/dashboard", "/inbox", "/journal", "/templates", "/people", "/login", "/rejoin",
  "/privacy", "/terms", "/contact", "/auth/update-password", "/oauth/consent",
  "/documents", "/documents/new", "/documents/import",
  "/share", "/memos", "/memos/new", "/tasks", "/tasks/new", "/projects",
  "/posts", "/posts/new", "/posts/drafts", "/posts/manage",
  "/channels", "/channels/new",
  "/calendar", "/calendar/events/new", "/calendar/meet/new", "/calendar/google/callback",
  "/settings", "/settings/account", "/settings/calendar", "/settings/notion",
  "/settings/notifications", "/settings/feedback", "/settings/integrations/notion/callback",
  "/me", "/me/edit", "/me/posts", "/me/settings",
])

const ROUTE_TEMPLATES: Array<{ pattern: RegExp; template: string }> = [
  { pattern: /^\/s\/[^/]+$/, template: "/s/[slug]" },
  { pattern: /^\/api\/v1\/public\/shares\/[^/]+$/, template: "/api/v1/public/shares/[slug]" },
  { pattern: /^\/api\/v1\/public\/shares\/[^/]+\/comments$/, template: "/api/v1/public/shares/[slug]/comments" },
  { pattern: /^\/api\/v1\/documents\/[^/]+\/review_share$/, template: "/api/v1/documents/[id]/review_share" },
  { pattern: /^\/api\/v1\/documents\/[^/]+\/review_comments\/[^/]+$/, template: "/api/v1/documents/[id]/review_comments/[id]" },
  { pattern: /^\/t\/[^/]+$/, template: "/t/[slug]" },
  { pattern: /^\/api\/v1\/template-gallery$/, template: "/api/v1/template-gallery" },
  { pattern: /^\/api\/v1\/project-templates\/[^/]+$/, template: "/api/v1/project-templates/[slug]" },
  { pattern: /^\/api\/v1\/project-templates$/, template: "/api/v1/project-templates" },
  { pattern: /^\/api\/v1\/projects\/[^/]+\/template\/preview$/, template: "/api/v1/projects/[id]/template/preview" },
  { pattern: /^\/api\/v1\/projects\/[^/]+\/template$/, template: "/api/v1/projects/[id]/template" },
  { pattern: /^\/api\/v1\/public\/templates\/[^/]+\/clone$/, template: "/api/v1/public/templates/[slug]/clone" },
  { pattern: /^\/api\/v1\/public\/templates\/[^/]+$/, template: "/api/v1/public/templates/[slug]" },
  { pattern: /^\/e\/[^/]+$/, template: "/e/[slug]" },
  { pattern: /^\/api\/v1\/events\/[^/]+$/, template: "/api/v1/events/[slug]" },
  { pattern: /^\/api\/v1\/events\/[^/]+\/registrations$/, template: "/api/v1/events/[slug]/registrations" },
  { pattern: /^\/api\/v1\/calendar\/events\/[^/]+\/registration$/, template: "/api/v1/calendar/events/[id]/registration" },
  { pattern: /^\/calendar-list-invites\/[^/]+$/, template: "/calendar-list-invites/[token]" },
  { pattern: /^\/api\/v1\/calendar\/lists\/[^/]+\/memos$/, template: "/api/v1/calendar/lists/[id]/memos" },
  { pattern: /^\/api\/v1\/calendar\/events\/[^/]+\/memos$/, template: "/api/v1/calendar/events/[id]/memos" },
  { pattern: /^\/api\/v1\/calendar\/lists\/[^/]+\/invite$/, template: "/api/v1/calendar/lists/[id]/invite" },
  { pattern: /^\/api\/v1\/calendar\/lists\/[^/]+\/members$/, template: "/api/v1/calendar/lists/[id]/members" },
  { pattern: /^\/api\/v1\/calendar\/lists\/[^/]+\/members\/[^/]+$/, template: "/api/v1/calendar/lists/[id]/members/[userId]" },
  { pattern: /^\/api\/v1\/calendar-list-invites\/[^/]+$/, template: "/api/v1/calendar-list-invites/[token]" },
  { pattern: /^\/api\/v1\/calendar-list-invites\/[^/]+\/join$/, template: "/api/v1/calendar-list-invites/[token]/join" },
  { pattern: /^\/project-invites\/[^/]+$/, template: "/project-invites/[token]" },
  { pattern: /^\/channel-invites\/[^/]+$/, template: "/channel-invites/[token]" },
  { pattern: /^\/invite\/[^/]+$/, template: "/invite/[publicId]" },
  // workers-api/src/index.ts の route。具体的なものを先に。ここに無い API は /[unlisted]。
  { pattern: /^\/api\/v1\/project-invites\/[^/]+\/join$/, template: "/api/v1/project-invites/[token]/join" },
  { pattern: /^\/api\/v1\/project-invites\/[^/]+$/, template: "/api/v1/project-invites/[token]" },
  { pattern: /^\/api\/v1\/channel-invites\/[^/]+\/join$/, template: "/api/v1/channel-invites/[token]/join" },
  { pattern: /^\/api\/v1\/channel-invites\/[^/]+$/, template: "/api/v1/channel-invites/[token]" },
  { pattern: /^\/api\/v1\/people\/invites\/[^/]+$/, template: "/api/v1/people/invites/[publicId]" },
  { pattern: /^\/api\/v1\/people\/search$/, template: "/api/v1/people/search" },
  { pattern: /^\/api\/v1\/posts\/[^/]+$/, template: "/api/v1/posts/[slug]" },
  { pattern: /^\/api\/v1\/posts$/, template: "/api/v1/posts" },
  { pattern: /^\/api\/v1\/profiles\/[^/]+$/, template: "/api/v1/profiles/[username]" },
  { pattern: /^\/api\/v1\/follows\/(following|followers|recommendations|search|relation)$/, template: "/api/v1/follows/[collection]" },
  { pattern: /^\/api\/v1\/follows\/[^/]+$/, template: "/api/v1/follows/[id]" },
  { pattern: /^\/api\/v1\/follows$/, template: "/api/v1/follows" },
  { pattern: /^\/api\/v1\/focus_sessions\/[^/]+\/(pause|resume|complete)$/, template: "/api/v1/focus_sessions/[id]/[action]" },
  { pattern: /^\/api\/v1\/focus_sessions$/, template: "/api/v1/focus_sessions" },
  { pattern: /^\/api\/v1\/calendar\/lists\/[^/]+$/, template: "/api/v1/calendar/lists/[id]" },
  { pattern: /^\/api\/v1\/calendar\/lists$/, template: "/api/v1/calendar/lists" },
  { pattern: /^\/api\/v1\/calendar\/events\/[^/]+\/respond$/, template: "/api/v1/calendar/events/[id]/respond" },
  { pattern: /^\/api\/v1\/calendar\/events\/[^/]+\/choose_slot$/, template: "/api/v1/calendar/events/[id]/choose_slot" },
  { pattern: /^\/api\/v1\/calendar\/events\/[^/]+$/, template: "/api/v1/calendar/events/[id]" },
  { pattern: /^\/api\/v1\/calendar\/events$/, template: "/api/v1/calendar/events" },
  { pattern: /^\/api\/v1\/calendar$/, template: "/api/v1/calendar" },
  { pattern: /^\/api\/v1\/journal_entries\/[^/]+$/, template: "/api/v1/journal_entries/[id]" },
  { pattern: /^\/api\/v1\/search$/, template: "/api/v1/search" },
  { pattern: /^\/api\/v1\/journal_review$/, template: "/api/v1/journal_review" },
  { pattern: /^\/api\/v1\/journal_entries$/, template: "/api/v1/journal_entries" },
  { pattern: /^\/api\/v1\/push_subscriptions\/test$/, template: "/api/v1/push_subscriptions/test" },
  { pattern: /^\/api\/v1\/push_subscriptions\/[^/]+$/, template: "/api/v1/push_subscriptions/[id]" },
  { pattern: /^\/api\/v1\/push_subscriptions$/, template: "/api/v1/push_subscriptions" },
  { pattern: /^\/api\/v1\/channels\/[^/]+\/members\/[^/]+$/, template: "/api/v1/channels/[slug]/members/[id]" },
  { pattern: /^\/api\/v1\/channels\/[^/]+\/focus_logs$/, template: "/api/v1/channels/[slug]/focus_logs" },
  { pattern: /^\/api\/v1\/channels\/[^/]+\/focus_logs\/[^/]+$/, template: "/api/v1/channels/[slug]/focus_logs/[id]" },
  { pattern: /^\/api\/v1\/channels\/[^/]+\/members$/, template: "/api/v1/channels/[slug]/members" },
  { pattern: /^\/api\/v1\/channels\/[^/]+\/invite$/, template: "/api/v1/channels/[slug]/invite" },
  { pattern: /^\/api\/v1\/channels\/[^/]+\/memos$/, template: "/api/v1/channels/[slug]/memos" },
  { pattern: /^\/api\/v1\/channels\/[^/]+\/pin$/, template: "/api/v1/channels/[slug]/pin" },
  { pattern: /^\/api\/v1\/channels\/reorder$/, template: "/api/v1/channels/reorder" },
  { pattern: /^\/api\/v1\/channels\/[^/]+$/, template: "/api/v1/channels/[slug]" },
  { pattern: /^\/api\/v1\/channels$/, template: "/api/v1/channels" },
  { pattern: /^\/api\/v1\/memos\/[^/]+\/shares\/[^/]+$/, template: "/api/v1/memos/[id]/shares/[id]" },
  { pattern: /^\/api\/v1\/memos\/[^/]+\/shares$/, template: "/api/v1/memos/[id]/shares" },
  { pattern: /^\/api\/v1\/memos\/[^/]+\/channels\/[^/]+$/, template: "/api/v1/memos/[id]/channels/[id]" },
  { pattern: /^\/api\/v1\/memos\/[^/]+\/channels$/, template: "/api/v1/memos/[id]/channels" },
  { pattern: /^\/api\/v1\/memos\/[^/]+\/comments$/, template: "/api/v1/memos/[id]/comments" },
  { pattern: /^\/api\/v1\/memos\/[^/]+\/delegate$/, template: "/api/v1/memos/[id]/delegate" },
  { pattern: /^\/api\/v1\/memos\/[^/]+$/, template: "/api/v1/memos/[id]" },
  { pattern: /^\/api\/v1\/memos$/, template: "/api/v1/memos" },
  { pattern: /^\/api\/v1\/notifications\/mark_all_read$/, template: "/api/v1/notifications/mark_all_read" },
  { pattern: /^\/api\/v1\/notifications\/[^/]+$/, template: "/api/v1/notifications/[id]" },
  { pattern: /^\/api\/v1\/notifications$/, template: "/api/v1/notifications" },
  { pattern: /^\/api\/v1\/projects\/[^/]+\/status_options\/reorder$/, template: "/api/v1/projects/[id]/status_options/reorder" },
  { pattern: /^\/api\/v1\/projects\/[^/]+\/status_options\/[^/]+$/, template: "/api/v1/projects/[id]/status_options/[id]" },
  { pattern: /^\/api\/v1\/projects\/[^/]+\/status_options$/, template: "/api/v1/projects/[id]/status_options" },
  { pattern: /^\/api\/v1\/projects\/[^/]+\/board_order$/, template: "/api/v1/projects/[id]/board_order" },
  { pattern: /^\/api\/v1\/projects\/[^/]+\/invite$/, template: "/api/v1/projects/[id]/invite" },
  { pattern: /^\/api\/v1\/projects\/[^/]+\/tasks$/, template: "/api/v1/projects/[id]/tasks" },
  { pattern: /^\/api\/v1\/projects\/[^/]+\/inbox$/, template: "/api/v1/projects/[id]/inbox" },
  { pattern: /^\/api\/v1\/projects\/[^/]+$/, template: "/api/v1/projects/[id]" },
  { pattern: /^\/api\/v1\/projects$/, template: "/api/v1/projects" },
  { pattern: /^\/api\/v1\/documents\/import\/quota$/, template: "/api/v1/documents/import/quota" },
  { pattern: /^\/api\/v1\/documents\/import$/, template: "/api/v1/documents/import" },
  { pattern: /^\/api\/v1\/documents\/link_index$/, template: "/api/v1/documents/link_index" },
  { pattern: /^\/api\/v1\/documents\/[^/]+\/publish$/, template: "/api/v1/documents/[id]/publish" },
  { pattern: /^\/api\/v1\/documents\/[^/]+\/revisions$/, template: "/api/v1/documents/[id]/revisions" },
  { pattern: /^\/api\/v1\/documents\/[^/]+\/revisions\/[^/]+$/, template: "/api/v1/documents/[id]/revisions/[revisionId]" },
  { pattern: /^\/api\/v1\/documents\/[^/]+\/revisions\/[^/]+\/restore$/, template: "/api/v1/documents/[id]/revisions/[revisionId]/restore" },
  { pattern: /^\/api\/v1\/documents\/[^/]+\/markdown$/, template: "/api/v1/documents/[id]/markdown" },
  { pattern: /^\/api\/v1\/documents\/[^/]+$/, template: "/api/v1/documents/[id]" },
  { pattern: /^\/api\/v1\/documents$/, template: "/api/v1/documents" },
  { pattern: /^\/api\/v1\/tasks\/[^/]+\/(transition|approve|partial_approve|revise|create_document|link_document|unlink_document)$/, template: "/api/v1/tasks/[id]/[action]" },
  { pattern: /^\/api\/v1\/tasks\/[^/]+$/, template: "/api/v1/tasks/[id]" },
  { pattern: /^\/api\/v1\/tasks$/, template: "/api/v1/tasks" },
  { pattern: /^\/api\/v1\/integrations\/notion\/connection$/, template: "/api/v1/integrations/notion/connection" },
  { pattern: /^\/api\/v1\/integrations\/notion\/oauth\/start$/, template: "/api/v1/integrations/notion/oauth/start" },
  { pattern: /^\/api\/v1\/integrations\/notion\/oauth\/callback$/, template: "/api/v1/integrations/notion/oauth/callback" },
  { pattern: /^\/api\/v1\/integrations\/notion\/sync$/, template: "/api/v1/integrations/notion/sync" },
  { pattern: /^\/api\/v1\/integrations\/notion\/push$/, template: "/api/v1/integrations/notion/push" },
  { pattern: /^\/api\/v1\/integrations\/google_calendar\/connection$/, template: "/api/v1/integrations/google_calendar/connection" },
  { pattern: /^\/api\/v1\/integrations\/google_calendar\/oauth\/start$/, template: "/api/v1/integrations/google_calendar/oauth/start" },
  { pattern: /^\/api\/v1\/integrations\/google_calendar\/oauth\/callback$/, template: "/api/v1/integrations/google_calendar/oauth/callback" },
  { pattern: /^\/api\/v1\/integrations\/google_calendar\/events$/, template: "/api/v1/integrations/google_calendar/events" },
  { pattern: /^\/api\/v1\/onboarding$/, template: "/api/v1/onboarding" },
  // the review note travels only in the request body, which is never sent; the path keeps no ID.
  { pattern: /^\/api\/v1\/bot\/requests\/[^/]+\/(cancel|wake|review)$/, template: "/api/v1/bot/requests/[id]/[action]" },
  { pattern: /^\/api\/v1\/bot\/inbox$/, template: "/api/v1/bot/inbox" },
  { pattern: /^\/api\/v1\/inbox$/, template: "/api/v1/inbox" },
  { pattern: /^\/api\/v1\/dashboard$/, template: "/api/v1/dashboard" },
  { pattern: /^\/api\/v1\/home\/resume$/, template: "/api/v1/home/resume" },
  { pattern: /^\/api\/v1\/journal_reminder_preference$/, template: "/api/v1/journal_reminder_preference" },
  { pattern: /^\/api\/v1\/me$/, template: "/api/v1/me" },
  { pattern: /^\/api\/v1\/account\/rejoin$/, template: "/api/v1/account/rejoin" },
  { pattern: /^\/api\/v1\/account$/, template: "/api/v1/account" },
  { pattern: /^\/api\/v1\/events$/, template: "/api/v1/events" },
  { pattern: /^\/api\/v1\/health$/, template: "/api/v1/health" },
  { pattern: /^\/api\/v1\/_migration\/session$/, template: "/api/v1/_migration/session" },
  { pattern: /^\/documents\/[^/]+\/edit$/, template: "/documents/[id]/edit" },
  { pattern: /^\/documents\/[^/]+$/, template: "/documents/[id]" },
  { pattern: /^\/tasks\/[^/]+\/edit$/, template: "/tasks/[id]/edit" },
  { pattern: /^\/tasks\/[^/]+$/, template: "/tasks/[id]" },
  { pattern: /^\/projects\/[^/]+\/new$/, template: "/projects/[id]/new" },
  { pattern: /^\/projects\/[^/]+\/board$/, template: "/projects/[id]/board" },
  { pattern: /^\/projects\/[^/]+$/, template: "/projects/[id]" },
  { pattern: /^\/memos\/[^/]+$/, template: "/memos/[id]" },
  { pattern: /^\/posts\/[^/]+\/edit$/, template: "/posts/[id]/edit" },
  { pattern: /^\/channels\/[^/]+\/focus$/, template: "/channels/[slug]/focus" },
  { pattern: /^\/channels\/[^/]+\/edit$/, template: "/channels/[slug]/edit" },
  { pattern: /^\/channels\/[^/]+$/, template: "/channels/[slug]" },
  { pattern: /^\/u\/[^/]+$/, template: "/u/[username]" },
  { pattern: /^\/p\/[^/]+$/, template: "/p/[slug]" },
]

/** 文字列からメール・トークンらしきものを伏せ、長さを切る。 */
export function redactText(value: string): string {
  const redacted = value
    .replace(/((?:\/|%2f)(?:e|events|s|shares|t|templates|project-templates)(?:\/|%2f))[a-z0-9]{24}\b/gi, "$1[slug]")
    .replace(BOT_CREDENTIAL, "[bot-credential]")
    .replace(JWT, "[jwt]")
    .replace(BEARER, "$1 [redacted]")
    .replace(LONG_SECRETISH, "[secret]")
    .replace(BARE_TOKEN, "[token]")
    .replace(EMAIL, "[email]")
  return redacted.length > MAX_TEXT ? `${redacted.slice(0, MAX_TEXT)}…` : redacted
}

function isStaticAssetPath(path: string): boolean {
  return path.startsWith("/_next/") || path.startsWith("/serwist/")
}

/** クエリを除いたパスを、固定 route 名か /[unlisted] にする。 */
export function normalizeRoutePath(pathname: string): string {
  let path = pathname
  try {
    path = decodeURIComponent(pathname)
  } catch {
    // 壊れた % はそのまま分類する。
  }
  if (path.length > 1 && path.endsWith("/")) path = path.slice(0, -1)
  if (path === "") path = "/"
  if (STATIC_PATHS.has(path)) return path
  for (const route of ROUTE_TEMPLATES) {
    if (route.pattern.test(path)) return route.template
  }
  if (path.startsWith("/storage/")) return "/storage/[object]"
  if (path.startsWith("/api/")) return "/[unlisted]"
  if (isStaticAssetPath(path)) return path
  return "/[unlisted]"
}

function urlWithPath(value: string, path: string): string {
  try {
    const url = new URL(value, "https://placeholder.invalid")
    return url.origin === "https://placeholder.invalid" ? path : `${url.origin}${path}`
  } catch {
    return path
  }
}

/** 画面・API の URL。クエリとハッシュを落とし、動的部分は route 名にする。 */
export function scrubUrl(value: string): string {
  try {
    const url = new URL(value, "https://placeholder.invalid")
    return urlWithPath(value, normalizeRoutePath(url.pathname))
  } catch {
    return normalizeRoutePath(redactText(value.split(/[?#]/, 1)[0] ?? ""))
  }
}

/** スタック用。静的 asset 以外（ページ URL に紛れた招待トークン等）は残さない。 */
export function scrubFrameUrl(value: string): string {
  try {
    const url = new URL(value, "https://placeholder.invalid")
    const path = url.pathname.length > 1 && url.pathname.endsWith("/") ? url.pathname.slice(0, -1) : url.pathname
    if (!isStaticAssetPath(path)) return urlWithPath(value, "/[frame]")
    return urlWithPath(value, path)
  } catch {
    return "/[frame]"
  }
}

function scrubFrames(exception: Json): void {
  const stacktrace = exception.stacktrace as { frames?: Json[] } | undefined
  for (const frame of stacktrace?.frames ?? []) {
    // ソースの行そのもの（ユーザーの入力が含まれうる変数値）は送らない。
    delete frame.vars
    delete frame.pre_context
    delete frame.post_context
    delete frame.context_line
    if (typeof frame.abs_path === "string") frame.abs_path = scrubFrameUrl(frame.abs_path)
    if (typeof frame.filename === "string") frame.filename = scrubFrameUrl(frame.filename)
  }
}

type Breadcrumb = { category?: string; message?: string; data?: Json; type?: string }

/** パンくず: 入力・クリック・console の文言は捨て、通信と画面遷移はパスだけ残す。 */
export function scrubBreadcrumb<T extends object>(input: T): T | null {
  const crumb = input as unknown as Breadcrumb & T
  const category = crumb.category ?? ""
  if (category.startsWith("ui.") || category === "console" || category === "sentry.event") return null
  if (category === "fetch" || category === "xhr") {
    const data = crumb.data ?? {}
    return {
      ...crumb,
      message: undefined,
      data: {
        method: typeof data.method === "string" ? data.method : undefined,
        url: typeof data.url === "string" ? scrubUrl(data.url) : undefined,
        status_code: typeof data.status_code === "number" ? data.status_code : undefined,
      },
    }
  }
  if (category === "navigation") {
    const data = crumb.data ?? {}
    return {
      ...crumb,
      message: undefined,
      data: {
        from: typeof data.from === "string" ? scrubUrl(data.from) : undefined,
        to: typeof data.to === "string" ? scrubUrl(data.to) : undefined,
      },
    }
  }
  // それ以外は文言を持ちうるので捨てる。
  return null
}

/** beforeSend 用。request・user・extra・contexts の個人情報を落とす。 */
export function scrubEvent<T extends object>(event: T): T {
  const e = event as unknown as Json

  // 利用者は送らない（ID のハッシュも今は付けない）。
  delete e.user
  delete e.extra
  delete e.server_name

  const request = e.request as Json | undefined
  if (request) {
    e.request = {
      url: typeof request.url === "string" ? scrubUrl(request.url) : undefined,
      method: typeof request.method === "string" ? request.method : undefined,
    }
  }

  if (typeof e.transaction === "string") e.transaction = scrubUrl(e.transaction)
  if (typeof e.message === "string") e.message = redactText(e.message)
  const logentry = e.logentry as Json | undefined
  if (logentry) {
    if (typeof logentry.message === "string") logentry.message = redactText(logentry.message)
    delete logentry.params
  }

  const exception = e.exception as { values?: Json[] } | undefined
  for (const value of exception?.values ?? []) {
    if (typeof value.value === "string") value.value = redactText(value.value)
    scrubFrames(value)
  }

  const breadcrumbs = e.breadcrumbs as Breadcrumb[] | undefined
  if (Array.isArray(breadcrumbs)) {
    e.breadcrumbs = breadcrumbs.map((crumb) => scrubBreadcrumb(crumb)).filter((crumb) => crumb !== null)
  }

  // 端末・ブラウザ・OS の種類だけ残す。
  const contexts = e.contexts as Json | undefined
  if (contexts) {
    const kept: Json = {}
    for (const key of ["browser", "os", "device", "runtime"]) {
      if (contexts[key]) kept[key] = contexts[key]
    }
    e.contexts = kept
  }

  const tags = e.tags as Json | undefined
  if (tags) {
    for (const [key, value] of Object.entries(tags)) {
      if (typeof value === "string") tags[key] = redactText(value)
    }
  }

  return event
}
