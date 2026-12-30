export function publicEventPath(slug: string) {
  return `/e/${encodeURIComponent(slug)}`
}

export interface ApiRoutingConfig {
  workersUrl?: string
}

export function readApiRoutingConfig(): ApiRoutingConfig {
  return { workersUrl: process.env.NEXT_PUBLIC_WORKERS_API_URL }
}

export function resolveConfiguredApiBaseUrl(path: string, init?: RequestInit): string {
  return resolveApiBaseUrl(path, init, readApiRoutingConfig())
}

interface WorkersRoute {
  method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE"
  path: RegExp
  samplePath: string
}

export const WORKERS_READ_ROUTES: readonly WorkersRoute[] = [
  { method: "GET", path: /^\/api\/v1\/public\/shares\/[A-Za-z0-9]{24}$/, samplePath: "/api/v1/public/shares/ExampleShareToken1234567" },
  { method: "GET", path: /^\/api\/v1\/documents\/\d+\/review_share$/, samplePath: "/api/v1/documents/9/review_share" },
  { method: "GET", path: /^\/api\/v1\/template-gallery$/, samplePath: "/api/v1/template-gallery" },
  { method: "GET", path: /^\/api\/v1\/project-templates$/, samplePath: "/api/v1/project-templates" },
  { method: "GET", path: /^\/api\/v1\/projects\/\d+\/template$/, samplePath: "/api/v1/projects/42/template" },
  { method: "GET", path: /^\/api\/v1\/public\/templates\/[A-Za-z0-9]{24}$/, samplePath: "/api/v1/public/templates/aaaaaaaaaaaaaaaaaaaaaaaa" },
  { method: "GET", path: /^\/api\/v1\/events\/[A-Za-z0-9]{24}$/, samplePath: "/api/v1/events/ExampleEventToken1234567" },
  { method: "GET", path: /^\/api\/v1\/events\/[A-Za-z0-9]{24}\/registrations$/, samplePath: "/api/v1/events/ExampleEventToken1234567/registrations" },
  { method: "GET", path: /^\/api\/v1\/calendar\/events\/\d+\/registration$/, samplePath: "/api/v1/calendar/events/7/registration" },
  { method: "GET", path: /^\/api\/v1\/projects\/timeline$/, samplePath: "/api/v1/projects/timeline" },
  { method: "GET", path: /^\/api\/v1\/projects\/\d+\/status_options$/, samplePath: "/api/v1/projects/42/status_options" },
  { method: "GET", path: /^\/api\/v1\/calendar-list-invites\/[^/]+$/, samplePath: "/api/v1/calendar-list-invites/inviteToken" },
  { method: "GET", path: /^\/api\/v1\/calendar\/lists\/\d+\/members$/, samplePath: "/api/v1/calendar/lists/7/members" },
  { method: "GET", path: /^\/api\/v1\/calendar\/lists\/\d+\/memos$/, samplePath: "/api/v1/calendar/lists/7/memos" },
  { method: "GET", path: /^\/api\/v1\/calendar\/events\/\d+\/memos$/, samplePath: "/api/v1/calendar/events/7/memos" },
  { method: "GET", path: /^\/api\/v1\/calendar\/lists\/\d+\/invite$/, samplePath: "/api/v1/calendar/lists/7/invite" },
  { method: "GET", path: /^\/api\/v1\/calendar$/, samplePath: "/api/v1/calendar" },
  { method: "GET", path: /^\/api\/v1\/dashboard$/, samplePath: "/api/v1/dashboard" },
  { method: "GET", path: /^\/api\/v1\/home\/resume$/, samplePath: "/api/v1/home/resume" },
  { method: "GET", path: /^\/api\/v1\/notifications$/, samplePath: "/api/v1/notifications" },
  { method: "GET", path: /^\/api\/v1\/journal_reminder_preference$/, samplePath: "/api/v1/journal_reminder_preference" },
  { method: "GET", path: /^\/api\/v1\/search$/, samplePath: "/api/v1/search" },
  { method: "GET", path: /^\/api\/v1\/journal_review$/, samplePath: "/api/v1/journal_review" },
  { method: "GET", path: /^\/api\/v1\/journal_entries$/, samplePath: "/api/v1/journal_entries" },
  { method: "GET", path: /^\/api\/v1\/journal_entries\/\d+$/, samplePath: "/api/v1/journal_entries/7" },
  { method: "GET", path: /^\/api\/v1\/push_subscriptions$/, samplePath: "/api/v1/push_subscriptions" },
  { method: "GET", path: /^\/api\/v1\/focus_sessions$/, samplePath: "/api/v1/focus_sessions" },
  { method: "GET", path: /^\/api\/v1\/posts\/[^/]+$/, samplePath: "/api/v1/posts/public-slug" },
  { method: "GET", path: /^\/api\/v1\/posts$/, samplePath: "/api/v1/posts" },
  { method: "GET", path: /^\/api\/v1\/profiles\/[^/]+$/, samplePath: "/api/v1/profiles/writer" },
  { method: "GET", path: /^\/api\/v1\/people\/invites\/[^/]+$/, samplePath: "/api/v1/people/invites/rn_public001" },
  { method: "GET", path: /^\/api\/v1\/people\/search$/, samplePath: "/api/v1/people/search" },
  { method: "GET", path: /^\/api\/v1\/onboarding$/, samplePath: "/api/v1/onboarding" },
  { method: "GET", path: /^\/api\/v1\/follows\/(?:following|followers|recommendations|search|relation)$/, samplePath: "/api/v1/follows/following" },
  { method: "GET", path: /^\/api\/v1\/content-protection$/, samplePath: "/api/v1/content-protection" },
  { method: "GET", path: /^\/api\/v1\/memos$/, samplePath: "/api/v1/memos" },
  { method: "GET", path: /^\/api\/v1\/memos\/\d+$/, samplePath: "/api/v1/memos/9" },
  { method: "GET", path: /^\/api\/v1\/memos\/\d+\/shares$/, samplePath: "/api/v1/memos/9/shares" },
  { method: "GET", path: /^\/api\/v1\/memos\/\d+\/comments$/, samplePath: "/api/v1/memos/9/comments" },
  { method: "GET", path: /^\/api\/v1\/channels$/, samplePath: "/api/v1/channels" },
  { method: "GET", path: /^\/api\/v1\/open-channels$/, samplePath: "/api/v1/open-channels" },
  { method: "GET", path: /^\/api\/v1\/channels\/[^/]+$/, samplePath: "/api/v1/channels/focus" },
  { method: "GET", path: /^\/api\/v1\/channels\/[^/]+\/memos$/, samplePath: "/api/v1/channels/focus/memos" },
  { method: "GET", path: /^\/api\/v1\/channels\/[^/]+\/focus_logs$/, samplePath: "/api/v1/channels/focus/focus_logs" },
  { method: "DELETE", path: /^\/api\/v1\/channels\/[^/]+\/focus_logs\/\d+$/, samplePath: "/api/v1/channels/focus/focus_logs/7" },
  { method: "GET", path: /^\/api\/v1\/channels\/[^/]+\/members$/, samplePath: "/api/v1/channels/focus/members" },
  { method: "GET", path: /^\/api\/v1\/channels\/[^/]+\/invite$/, samplePath: "/api/v1/channels/focus/invite" },
  { method: "GET", path: /^\/api\/v1\/channel-invites\/[^/]+$/, samplePath: "/api/v1/channel-invites/publicToken" },
  { method: "GET", path: /^\/api\/v1\/projects$/, samplePath: "/api/v1/projects" },
  { method: "GET", path: /^\/api\/v1\/projects\/\d+$/, samplePath: "/api/v1/projects/42" },
  { method: "GET", path: /^\/api\/v1\/projects\/\d+\/tasks$/, samplePath: "/api/v1/projects/42/tasks" },
  { method: "GET", path: /^\/api\/v1\/projects\/\d+\/inbox$/, samplePath: "/api/v1/projects/42/inbox" },
  { method: "GET", path: /^\/api\/v1\/projects\/\d+\/invite$/, samplePath: "/api/v1/projects/42/invite" },
  { method: "GET", path: /^\/api\/v1\/project-invites\/[^/]+$/, samplePath: "/api/v1/project-invites/publicToken" },
  { method: "GET", path: /^\/api\/v1\/inbox$/, samplePath: "/api/v1/inbox" },
  { method: "GET", path: /^\/api\/v1\/tasks$/, samplePath: "/api/v1/tasks" },
  { method: "GET", path: /^\/api\/v1\/tasks\/\d+$/, samplePath: "/api/v1/tasks/10" },
  { method: "GET", path: /^\/api\/v1\/documents$/, samplePath: "/api/v1/documents" },
  { method: "GET", path: /^\/api\/v1\/documents\/\d+$/, samplePath: "/api/v1/documents/9" },
  { method: "GET", path: /^\/api\/v1\/documents\/\d+\/revisions$/, samplePath: "/api/v1/documents/9/revisions" },
  { method: "GET", path: /^\/api\/v1\/documents\/\d+\/revisions\/\d+$/, samplePath: "/api/v1/documents/9/revisions/9" },
  { method: "POST", path: /^\/api\/v1\/documents\/\d+\/revisions\/\d+\/restore$/, samplePath: "/api/v1/documents/9/revisions/9/restore" },
  { method: "GET", path: /^\/api\/v1\/documents\/\d+\/markdown$/, samplePath: "/api/v1/documents/9/markdown" },
  // wiki リンク解決用の本人 Document の索引（Workers のみ。Rails にはない）。
  { method: "GET", path: /^\/api\/v1\/documents\/link_index$/, samplePath: "/api/v1/documents/link_index" },
  { method: "GET", path: /^\/api\/v1\/documents\/import\/quota$/, samplePath: "/api/v1/documents/import/quota" },
  { method: "GET", path: /^\/api\/v1\/me$/, samplePath: "/api/v1/me" },
]

export const WORKERS_WRITE_ROUTES: readonly WorkersRoute[] = [
  { method: "POST", path: /^\/api\/v1\/app_ai$/, samplePath: "/api/v1/app_ai" },
  { method: "POST", path: /^\/api\/v1\/documents\/\d+\/review_share$/, samplePath: "/api/v1/documents/9/review_share" },
  { method: "PATCH", path: /^\/api\/v1\/documents\/\d+\/review_share$/, samplePath: "/api/v1/documents/9/review_share" },
  { method: "DELETE", path: /^\/api\/v1\/documents\/\d+\/review_share$/, samplePath: "/api/v1/documents/9/review_share" },
  { method: "PATCH", path: /^\/api\/v1\/documents\/\d+\/review_comments\/\d+$/, samplePath: "/api/v1/documents/9/review_comments/1" },
  { method: "DELETE", path: /^\/api\/v1\/documents\/\d+\/review_comments\/\d+$/, samplePath: "/api/v1/documents/9/review_comments/1" },
  { method: "POST", path: /^\/api\/v1\/public\/shares\/[A-Za-z0-9]{24}\/comments$/, samplePath: "/api/v1/public/shares/ExampleShareToken1234567/comments" },

  { method: "DELETE", path: /^\/api\/v1\/project-templates\/[A-Za-z0-9]{24}$/, samplePath: "/api/v1/project-templates/aaaaaaaaaaaaaaaaaaaaaaaa" },
  { method: "PATCH", path: /^\/api\/v1\/project-templates\/[A-Za-z0-9]{24}$/, samplePath: "/api/v1/project-templates/aaaaaaaaaaaaaaaaaaaaaaaa" },
  { method: "POST", path: /^\/api\/v1\/projects\/\d+\/template\/preview$/, samplePath: "/api/v1/projects/42/template/preview" },
  { method: "DELETE", path: /^\/api\/v1\/projects\/\d+\/template$/, samplePath: "/api/v1/projects/42/template" },
  { method: "PATCH", path: /^\/api\/v1\/projects\/\d+\/template$/, samplePath: "/api/v1/projects/42/template" },
  { method: "PUT", path: /^\/api\/v1\/projects\/\d+\/template$/, samplePath: "/api/v1/projects/42/template" },
  { method: "POST", path: /^\/api\/v1\/public\/templates\/[A-Za-z0-9]{24}\/clone$/, samplePath: "/api/v1/public/templates/aaaaaaaaaaaaaaaaaaaaaaaa/clone" },
  { method: "POST", path: /^\/api\/v1\/documents\/\d+\/protection$/, samplePath: "/api/v1/documents/9/protection" },
  { method: "POST", path: /^\/api\/v1\/memos\/\d+\/protection$/, samplePath: "/api/v1/memos/9/protection" },
  { method: "PATCH", path: /^\/api\/v1\/calendar\/events\/\d+\/registration$/, samplePath: "/api/v1/calendar/events/7/registration" },
  { method: "POST", path: /^\/api\/v1\/events\/[A-Za-z0-9]{24}\/registrations$/, samplePath: "/api/v1/events/ExampleEventToken1234567/registrations" },
  { method: "DELETE", path: /^\/api\/v1\/events\/[A-Za-z0-9]{24}\/registrations$/, samplePath: "/api/v1/events/ExampleEventToken1234567/registrations" },
  { method: "DELETE", path: /^\/api\/v1\/account$/, samplePath: "/api/v1/account" },
  { method: "POST", path: /^\/api\/v1\/account\/rejoin$/, samplePath: "/api/v1/account/rejoin" },
  { method: "PATCH", path: /^\/api\/v1\/me$/, samplePath: "/api/v1/me" },
  { method: "PATCH", path: /^\/api\/v1\/onboarding$/, samplePath: "/api/v1/onboarding" },
  { method: "POST", path: /^\/api\/v1\/follows$/, samplePath: "/api/v1/follows" },
  { method: "DELETE", path: /^\/api\/v1\/follows\/\d+$/, samplePath: "/api/v1/follows/7" },
  { method: "POST", path: /^\/api\/v1\/focus_sessions$/, samplePath: "/api/v1/focus_sessions" },
  { method: "PATCH", path: /^\/api\/v1\/focus_sessions\/\d+\/(?:pause|resume|complete)$/, samplePath: "/api/v1/focus_sessions/7/pause" },
  { method: "POST", path: /^\/api\/v1\/channels$/, samplePath: "/api/v1/channels" },
  { method: "PATCH", path: /^\/api\/v1\/channels\/reorder$/, samplePath: "/api/v1/channels/reorder" },
  { method: "PATCH", path: /^\/api\/v1\/channels\/[^/]+$/, samplePath: "/api/v1/channels/focus" },
  { method: "DELETE", path: /^\/api\/v1\/channels\/[^/]+$/, samplePath: "/api/v1/channels/focus" },
  { method: "PATCH", path: /^\/api\/v1\/channels\/[^/]+\/pin$/, samplePath: "/api/v1/channels/focus/pin" },
  { method: "POST", path: /^\/api\/v1\/channels\/[^/]+\/members$/, samplePath: "/api/v1/channels/focus/members" },
  { method: "DELETE", path: /^\/api\/v1\/channels\/[^/]+\/members\/\d+$/, samplePath: "/api/v1/channels/focus/members/7" },
  { method: "POST", path: /^\/api\/v1\/channels\/[^/]+\/invite$/, samplePath: "/api/v1/channels/focus/invite" },
  { method: "DELETE", path: /^\/api\/v1\/channels\/[^/]+\/invite$/, samplePath: "/api/v1/channels/focus/invite" },
  { method: "POST", path: /^\/api\/v1\/channel-invites\/[^/]+\/join$/, samplePath: "/api/v1/channel-invites/publicToken/join" },
  { method: "POST", path: /^\/api\/v1\/open-channels\/[^/]+\/join$/, samplePath: "/api/v1/open-channels/focus/join" },
  { method: "DELETE", path: /^\/api\/v1\/channels\/[^/]+\/membership$/, samplePath: "/api/v1/channels/focus/membership" },
  { method: "DELETE", path: /^\/api\/v1\/calendar\/lists\/\d+\/invite$/, samplePath: "/api/v1/calendar/lists/7/invite" },
  { method: "DELETE", path: /^\/api\/v1\/calendar\/lists\/\d+\/members\/\d+$/, samplePath: "/api/v1/calendar/lists/7/members/8" },
  { method: "POST", path: /^\/api\/v1\/calendar-list-invites\/[^/]+\/join$/, samplePath: "/api/v1/calendar-list-invites/inviteToken/join" },
  { method: "POST", path: /^\/api\/v1\/calendar\/lists\/\d+\/memos$/, samplePath: "/api/v1/calendar/lists/7/memos" },
  { method: "POST", path: /^\/api\/v1\/calendar\/events\/\d+\/memos$/, samplePath: "/api/v1/calendar/events/7/memos" },
  { method: "POST", path: /^\/api\/v1\/calendar\/lists\/\d+\/invite$/, samplePath: "/api/v1/calendar/lists/7/invite" },
  { method: "POST", path: /^\/api\/v1\/calendar\/lists$/, samplePath: "/api/v1/calendar/lists" },
  { method: "PATCH", path: /^\/api\/v1\/calendar\/lists\/\d+$/, samplePath: "/api/v1/calendar/lists/2" },
  { method: "DELETE", path: /^\/api\/v1\/calendar\/lists\/\d+$/, samplePath: "/api/v1/calendar/lists/2" },
  { method: "PATCH", path: /^\/api\/v1\/calendar\/events\/\d+\/respond$/, samplePath: "/api/v1/calendar/events/9/respond" },
  { method: "POST", path: /^\/api\/v1\/calendar\/events\/\d+\/choose_slot$/, samplePath: "/api/v1/calendar/events/9/choose_slot" },
  { method: "POST", path: /^\/api\/v1\/calendar\/events$/, samplePath: "/api/v1/calendar/events" },
  { method: "PATCH", path: /^\/api\/v1\/calendar\/events\/\d+$/, samplePath: "/api/v1/calendar/events/9" },
  { method: "POST", path: /^\/api\/v1\/memos\/search$/, samplePath: "/api/v1/memos/search" },
  { method: "POST", path: /^\/api\/v1\/memos$/, samplePath: "/api/v1/memos" },
  { method: "PATCH", path: /^\/api\/v1\/memos\/\d+$/, samplePath: "/api/v1/memos/9" },
  { method: "DELETE", path: /^\/api\/v1\/memos\/\d+$/, samplePath: "/api/v1/memos/9" },
  { method: "POST", path: /^\/api\/v1\/memos\/\d+\/delegate$/, samplePath: "/api/v1/memos/9/delegate" },
  { method: "POST", path: /^\/api\/v1\/memos\/\d+\/shares$/, samplePath: "/api/v1/memos/9/shares" },
  { method: "DELETE", path: /^\/api\/v1\/memos\/\d+\/shares\/\d+$/, samplePath: "/api/v1/memos/9/shares/4" },
  { method: "POST", path: /^\/api\/v1\/memos\/\d+\/channels$/, samplePath: "/api/v1/memos/9/channels" },
  { method: "DELETE", path: /^\/api\/v1\/memos\/\d+\/channels\/\d+$/, samplePath: "/api/v1/memos/9/channels/2" },
  { method: "POST", path: /^\/api\/v1\/memos\/\d+\/comments$/, samplePath: "/api/v1/memos/9/comments" },
  { method: "PATCH", path: /^\/api\/v1\/notifications\/\d+$/, samplePath: "/api/v1/notifications/9" },
  { method: "PATCH", path: /^\/api\/v1\/notifications\/mark_all_read$/, samplePath: "/api/v1/notifications/mark_all_read" },
  { method: "DELETE", path: /^\/api\/v1\/notifications\/\d+$/, samplePath: "/api/v1/notifications/9" },
  { method: "PATCH", path: /^\/api\/v1\/journal_reminder_preference$/, samplePath: "/api/v1/journal_reminder_preference" },
  { method: "POST", path: /^\/api\/v1\/journal_entries$/, samplePath: "/api/v1/journal_entries" },
  { method: "PATCH", path: /^\/api\/v1\/journal_entries\/\d+$/, samplePath: "/api/v1/journal_entries/7" },
  { method: "DELETE", path: /^\/api\/v1\/journal_entries\/\d+$/, samplePath: "/api/v1/journal_entries/7" },
  { method: "POST", path: /^\/api\/v1\/push_subscriptions$/, samplePath: "/api/v1/push_subscriptions" },
  { method: "POST", path: /^\/api\/v1\/push_subscriptions\/test$/, samplePath: "/api/v1/push_subscriptions/test" },
  { method: "DELETE", path: /^\/api\/v1\/push_subscriptions\/\d+$/, samplePath: "/api/v1/push_subscriptions/3" },
  { method: "POST", path: /^\/api\/v1\/projects$/, samplePath: "/api/v1/projects" },
  { method: "PATCH", path: /^\/api\/v1\/projects\/\d+$/, samplePath: "/api/v1/projects/42" },
  { method: "DELETE", path: /^\/api\/v1\/projects\/\d+$/, samplePath: "/api/v1/projects/42" },
  { method: "PATCH", path: /^\/api\/v1\/projects\/\d+\/board_order$/, samplePath: "/api/v1/projects/42/board_order" },
  { method: "POST", path: /^\/api\/v1\/projects\/\d+\/status_options$/, samplePath: "/api/v1/projects/42/status_options" },
  { method: "PATCH", path: /^\/api\/v1\/projects\/\d+\/status_options\/reorder$/, samplePath: "/api/v1/projects/42/status_options/reorder" },
  { method: "PATCH", path: /^\/api\/v1\/projects\/\d+\/status_options\/\d+$/, samplePath: "/api/v1/projects/42/status_options/7" },
  { method: "DELETE", path: /^\/api\/v1\/projects\/\d+\/status_options\/\d+$/, samplePath: "/api/v1/projects/42/status_options/7" },
  { method: "POST", path: /^\/api\/v1\/projects\/\d+\/invite$/, samplePath: "/api/v1/projects/42/invite" },
  { method: "DELETE", path: /^\/api\/v1\/projects\/\d+\/invite$/, samplePath: "/api/v1/projects/42/invite" },
  { method: "POST", path: /^\/api\/v1\/project-invites\/[^/]+\/join$/, samplePath: "/api/v1/project-invites/publicToken/join" },
  { method: "POST", path: /^\/api\/v1\/tasks$/, samplePath: "/api/v1/tasks" },
  { method: "PATCH", path: /^\/api\/v1\/tasks\/\d+$/, samplePath: "/api/v1/tasks/10" },
  { method: "DELETE", path: /^\/api\/v1\/tasks\/\d+$/, samplePath: "/api/v1/tasks/10" },
  { method: "PATCH", path: /^\/api\/v1\/tasks\/\d+\/transition$/, samplePath: "/api/v1/tasks/10/transition" },
  { method: "POST", path: /^\/api\/v1\/tasks\/\d+\/approve$/, samplePath: "/api/v1/tasks/10/approve" },
  { method: "POST", path: /^\/api\/v1\/tasks\/\d+\/partial_approve$/, samplePath: "/api/v1/tasks/10/partial_approve" },
  { method: "POST", path: /^\/api\/v1\/tasks\/\d+\/revise$/, samplePath: "/api/v1/tasks/10/revise" },
  { method: "POST", path: /^\/api\/v1\/tasks\/\d+\/create_document$/, samplePath: "/api/v1/tasks/10/create_document" },
  { method: "POST", path: /^\/api\/v1\/tasks\/\d+\/link_document$/, samplePath: "/api/v1/tasks/10/link_document" },
  { method: "DELETE", path: /^\/api\/v1\/tasks\/\d+\/unlink_document$/, samplePath: "/api/v1/tasks/10/unlink_document" },
  { method: "POST", path: /^\/api\/v1\/documents$/, samplePath: "/api/v1/documents" },
  // Obsidian の .md 取り込み（Workers のみ。Rails にはない）。
  { method: "POST", path: /^\/api\/v1\/documents\/import$/, samplePath: "/api/v1/documents/import" },
  { method: "PATCH", path: /^\/api\/v1\/documents\/\d+$/, samplePath: "/api/v1/documents/9" },
  { method: "DELETE", path: /^\/api\/v1\/documents\/\d+$/, samplePath: "/api/v1/documents/9" },
  { method: "POST", path: /^\/api\/v1\/documents\/\d+\/publish$/, samplePath: "/api/v1/documents/9/publish" },
  { method: "POST", path: /^\/api\/v1\/events$/, samplePath: "/api/v1/events" },
]

export const WORKERS_GOOGLE_CALENDAR_ROUTES: readonly WorkersRoute[] = [
  { method: "GET", path: /^\/api\/v1\/integrations\/google_calendar\/connection$/, samplePath: "/api/v1/integrations/google_calendar/connection" },
  { method: "DELETE", path: /^\/api\/v1\/integrations\/google_calendar\/connection$/, samplePath: "/api/v1/integrations/google_calendar/connection" },
  { method: "POST", path: /^\/api\/v1\/integrations\/google_calendar\/oauth\/start$/, samplePath: "/api/v1/integrations/google_calendar/oauth/start" },
  { method: "POST", path: /^\/api\/v1\/integrations\/google_calendar\/oauth\/callback$/, samplePath: "/api/v1/integrations/google_calendar/oauth/callback" },
  { method: "GET", path: /^\/api\/v1\/integrations\/google_calendar\/events$/, samplePath: "/api/v1/integrations/google_calendar/events" },
]

export const WORKERS_NOTION_ROUTES: readonly WorkersRoute[] = [
  { method: "GET", path: /^\/api\/v1\/integrations\/notion\/connection$/, samplePath: "/api/v1/integrations/notion/connection" },
  { method: "POST", path: /^\/api\/v1\/integrations\/notion\/connection$/, samplePath: "/api/v1/integrations/notion/connection" },
  { method: "PATCH", path: /^\/api\/v1\/integrations\/notion\/connection$/, samplePath: "/api/v1/integrations/notion/connection" },
  { method: "DELETE", path: /^\/api\/v1\/integrations\/notion\/connection$/, samplePath: "/api/v1/integrations/notion/connection" },
  { method: "POST", path: /^\/api\/v1\/integrations\/notion\/oauth\/start$/, samplePath: "/api/v1/integrations/notion/oauth/start" },
  { method: "POST", path: /^\/api\/v1\/integrations\/notion\/oauth\/callback$/, samplePath: "/api/v1/integrations/notion/oauth/callback" },
  { method: "POST", path: /^\/api\/v1\/integrations\/notion\/sync$/, samplePath: "/api/v1/integrations/notion/sync" },
  { method: "POST", path: /^\/api\/v1\/integrations\/notion\/push$/, samplePath: "/api/v1/integrations/notion/push" },
]

const BOT_UUID = "11111111-1111-4111-8111-111111111111"
export const WORKERS_BOT_ROUTES: readonly WorkersRoute[] = [
  { method: "POST", path: /^\/api\/v1\/bot\/context-pack$/, samplePath: "/api/v1/bot/context-pack" },
  { method: "GET", path: /^\/api\/v1\/bot\/style-settings$/, samplePath: "/api/v1/bot/style-settings" },
  { method: "PUT", path: /^\/api\/v1\/bot\/style-settings$/, samplePath: "/api/v1/bot/style-settings" },
  { method: "GET", path: /^\/api\/v1\/bot\/connections$/, samplePath: "/api/v1/bot/connections" },
  { method: "POST", path: /^\/api\/v1\/bot\/connections\/[0-9a-f-]{36}\/revoke$/, samplePath: `/api/v1/bot/connections/${BOT_UUID}/revoke` },
  { method: "POST", path: /^\/api\/v1\/bot\/consents\/[0-9a-f-]{36}\/(?:prepare|passkey|decision)$/, samplePath: `/api/v1/bot/consents/${BOT_UUID}/prepare` },
  { method: "GET", path: /^\/api\/v1\/bot\/passkeys$/, samplePath: "/api/v1/bot/passkeys" },
  { method: "POST", path: /^\/api\/v1\/bot\/passkeys\/registration\/(?:start|authorize|finish)$/, samplePath: "/api/v1/bot/passkeys/registration/start" },
  { method: "POST", path: /^\/api\/v1\/bot\/passkeys\/removal\/(?:start|finish)$/, samplePath: "/api/v1/bot/passkeys/removal/start" },
  { method: "GET", path: /^\/api\/v1\/bot\/requests$/, samplePath: "/api/v1/bot/requests" },
  { method: "GET", path: /^\/api\/v1\/bot\/requests\/preview$/, samplePath: "/api/v1/bot/requests/preview" },
  { method: "POST", path: /^\/api\/v1\/bot\/requests$/, samplePath: "/api/v1/bot/requests" },
  { method: "GET", path: /^\/api\/v1\/bot\/requests\/assignees$/, samplePath: "/api/v1/bot/requests/assignees" },
  { method: "PUT", path: /^\/api\/v1\/bot\/requests\/assignees$/, samplePath: "/api/v1/bot/requests/assignees" },
  { method: "POST", path: /^\/api\/v1\/bot\/requests\/[0-9a-f-]{36}\/(?:cancel|wake|review)$/, samplePath: `/api/v1/bot/requests/${BOT_UUID}/cancel` },
  { method: "GET", path: /^\/api\/v1\/bot\/inbox$/, samplePath: "/api/v1/bot/inbox" },
]

export const WORKERS_API_ROUTES: readonly WorkersRoute[] = [
  ...WORKERS_READ_ROUTES, ...WORKERS_WRITE_ROUTES,
  ...WORKERS_GOOGLE_CALENDAR_ROUTES, ...WORKERS_NOTION_ROUTES, ...WORKERS_BOT_ROUTES,
]

function workersOrigin(value: string | undefined): string | undefined {
  if (!value) return undefined

  try {
    const url = new URL(value)
    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.pathname !== "/" ||
      url.search ||
      url.hash
    ) {
      return undefined
    }
    return url.origin
  } catch {
    return undefined
  }
}

export function resolveApiBaseUrl(
  path: string,
  init: RequestInit | undefined,
  config: ApiRoutingConfig,
): string {
  const method = init?.method ?? "GET"
  const pathname = path.split("?", 1)[0]
  const unsafePath = !pathname.startsWith("/api/v1/") || path.includes("#") ||
    [...pathname].some(char => char.charCodeAt(0) <= 32 || char.charCodeAt(0) === 127 || char === "\\") ||
    pathname.split("/").some(segment => /^(?:\.|%2e){1,2}$/i.test(segment))
  if (unsafePath || !WORKERS_API_ROUTES.some(route => route.method === method && route.path.test(pathname))) {
    throw new Error("未対応のAPI操作です")
  }
  const origin = workersOrigin(config.workersUrl)
  if (!origin) throw new Error("APIの接続先が設定されていません")
  return origin
}
