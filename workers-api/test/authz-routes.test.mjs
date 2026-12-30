import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

// Authorization inventory for the Workers API route table. Every route
// dispatch in src/index.ts (a `pathname === "..."` literal or a
// `pathname.match(/.../)` pattern) must appear in ROUTE_CLASSES exactly once —
// an unclassified route fails this test, so adding a route requires deciding
// its authorization class here first. Regression guard for issue .
//
// Classes:
//   internal       — health/migration plumbing, not user data
//   public         — intentionally anonymous (posts, profiles, invite previews)
//   authenticated  — any valid session (rate-limit / abuse reviewed separately)
//   owner          — rows scoped by user_id = session user
//   member         — membership-scoped (project_memberships, channel_memberships, memo_shares)
//   boundary       — token/capability endpoints where the URL secret IS the grant
const CLASSES = new Set(["internal", "public", "authenticated", "owner", "member", "boundary"]);

const ROUTE_CLASSES = new Map([
  ["/api/v1/public/shares/:param", "public"],
  ["/api/v1/public/shares/:param/comments", "public"],
  ["/api/v1/documents/:id/review_share", "owner"],
  ["/api/v1/documents/:id/review_comments/:id", "owner"],

  ["/api/v1/template-gallery", "authenticated"],
  ["/api/v1/public/templates/:param", "public"],
  ["/api/v1/public/templates/:param/clone", "authenticated"],
  ["/api/v1/projects/:id/template", "owner"],
  ["/api/v1/projects/:id/template/preview", "owner"],
  ["/api/v1/project-templates", "owner"],
  ["/api/v1/project-templates/:param", "owner"],
  ["/api/v1/events/:param", "public"],
  ["/api/v1/events/:param/registrations", "authenticated"],
  ["/api/v1/calendar/events/:id/registration", "owner"],
  ["/api/v1/calendar-list-invites/:param/join", "boundary"],
  ["/api/v1/calendar-list-invites/:param", "boundary"],
  ["/api/v1/calendar/lists/:id/memos", "member"],
  ["/api/v1/calendar/events/:id/memos", "member"],
  ["/api/v1/calendar/lists/:id/members(?:/:id)?", "member"],
  ["/api/v1/calendar/lists/:id/invite", "owner"],
  ["/mcp", "authenticated"],
  ["/api/v1/bot/(management)", "owner"],
  ["/api/v1/bot/context-pack", "owner"],
  ["/api/v1/bot/style-settings", "owner"],
  ["/up", "internal"],
  ["/api/v1/health", "internal"],
  ["/api/v1/_migration/session", "internal"],

  ["/api/v1/posts", "public"],
  ["/api/v1/posts/:param", "public"],
  ["/api/v1/profiles/:param", "public"],
  ["/api/v1/people/invites/:param", "public"],

  ["/api/v1/project-invites/:param", "boundary"],
  ["/api/v1/channel-invites/:param", "boundary"],
  ["/api/v1/project-invites/:param/join", "boundary"],
  ["/api/v1/channel-invites/:param/join", "boundary"],
  ["/api/v1/account/rejoin", "boundary"],

  ["/api/v1/people/search", "authenticated"],
  ["/api/v1/events", "authenticated"],
  ["/api/v1/integrations/notion/oauth/start", "authenticated"],
  ["/api/v1/integrations/notion/oauth/callback", "authenticated"],
  ["/api/v1/integrations/google_calendar/oauth/start", "authenticated"],
  ["/api/v1/integrations/google_calendar/oauth/callback", "authenticated"],

  ["/api/v1/me", "owner"],
  ["/api/v1/account", "owner"],
  ["/api/v1/onboarding", "owner"],
  ["/api/v1/inbox", "owner"],
  ["/api/v1/dashboard", "owner"],
  ["/api/v1/home/resume", "owner"],
  ["/api/v1/focus_sessions", "owner"],
  ["/api/v1/focus_sessions/:id/(pause|resume|complete)", "owner"],
  ["/api/v1/calendar", "member"],
  ["/api/v1/calendar/lists(?:/:id)?", "owner"],
  ["/api/v1/calendar/events(?:/:id)?", "owner"],
  ["/api/v1/calendar/events/:id/respond", "owner"],
  ["/api/v1/calendar/events/:id/choose_slot", "owner"],
  ["/api/v1/notifications", "owner"],
  ["/api/v1/notifications/mark_all_read", "owner"],
  ["/api/v1/notifications/:id", "owner"],
  ["/api/v1/search", "member"],
  ["/api/v1/app_ai", "owner"],
  ["/api/v1/journal_review", "owner"],
  ["/api/v1/journal_entries(?:/:id)?", "owner"],
  ["/api/v1/journal_reminder_preference", "owner"],
  ["/api/v1/push_subscriptions", "owner"],
  ["/api/v1/push_subscriptions/test", "owner"],
  ["/api/v1/push_subscriptions/:id", "owner"],
  ["/api/v1/follows", "owner"],
  ["/api/v1/follows/:id", "owner"],
  ["/api/v1/follows/(following|followers|recommendations|search|relation)", "owner"],
  ["/api/v1/integrations/notion/connection", "owner"],
  ["/api/v1/integrations/notion/sync", "owner"],
  ["/api/v1/integrations/notion/push", "owner"],
  ["/api/v1/integrations/google_calendar/connection", "owner"],
  ["/api/v1/integrations/google_calendar/events", "owner"],
  ["/api/v1/projects/:id/invite", "member"],
  ["/api/v1/memos/:id/delegate", "owner"],
  ["/api/v1/memos/:id/shares(?:/:id)?", "owner"],

  ["/api/v1/projects/timeline", "member"],
  ["/api/v1/projects", "member"],
  ["/api/v1/projects(?:/:id(/(?:tasks|inbox))?)?", "member"],
  ["/api/v1/projects/:id/board_order", "member"],
  ["/api/v1/projects/:id/status_options(?:/(reorder|\\d+))?", "member"],
  ["/api/v1/tasks", "member"],
  ["/api/v1/tasks(?:/:id(/(?:transition|approve|partial_approve|revise|create_document|link_document|unlink_document))?)?", "member"],
  ["/api/v1/content-protection", "owner"],
  ["/api/v1/documents/:id/revisions", "owner"],
  ["/api/v1/documents/:id/revisions/:id", "owner"],
  ["/api/v1/documents/:id/revisions/:id/restore", "owner"],
  ["/api/v1/documents/:id/protection", "owner"],
  ["/api/v1/memos/:id/protection", "owner"],
  ["/api/v1/documents", "owner"],
  ["/api/v1/documents/link_index", "owner"],
  ["/api/v1/documents/import", "owner"],
  ["/api/v1/documents/import/quota", "owner"],
  ["/api/v1/documents(?:/:id(/(?:publish|markdown))?)?", "owner"],
  ["/api/v1/memos/search", "owner"],
  ["/api/v1/memos(?:/:id)?", "member"],
  ["/api/v1/memos/:id/channels(?:/:id)?", "owner"],
  ["/api/v1/memos/:id/comments", "member"],
  ["/api/v1/channels(?:/:param(?:/(pin))?)?", "member"],
  ["/api/v1/channels(?:/:param(?:/(memos))?)?", "member"],
  // GET members is member-scoped; POST/DELETE member management is channel-owner only.
  ["/api/v1/channels/:param/members(?:/:id)?", "member"],
  ["/api/v1/channels/:param/invite", "owner"],
  ["/api/v1/channels/:param/focus_logs", "member"],
  ["/api/v1/channels/:param/focus_logs/:id", "member"],
  ["/api/v1/channels/:param/membership", "member"],
  // Introductions of channels whose owner opened them; joining one grants membership.
  ["/api/v1/open-channels", "authenticated"],
  ["/api/v1/open-channels/:param/join", "authenticated"],
]);

function normalizeRegexSource(src) {
  return src
    .replace(/^\^/, "")
    .replace(/\$$/, "")
    .replace(/\\\//g, "/")
    .replace(/\(\?<([a-zA-Z_]+)>\[\^\/\]\+\)/g, ":param")
    .replace(/\(\[\^\/\]\+\)/g, ":param")
    .replace(/\(\\d\+\)/g, ":id");
}

function discoverRoutes(src) {
  const found = new Set();
  for (const m of src.matchAll(/pathname === "([^"]+)"/g)) found.add(m[1]);
  for (const m of src.matchAll(/pathname\.match\(\/(.*?)\/[a-z]*\)/g)) {
    found.add(normalizeRegexSource(m[1]));
  }
  if (src.includes("BOT_MANAGEMENT_PATH.test(pathname)")) found.add("/api/v1/bot/(management)");
  return found;
}

test("every routed path in src/index.ts is classified exactly once", () => {
  const indexPath = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "src", "index.ts");
  const discovered = discoverRoutes(readFileSync(indexPath, "utf8"));
  const unclassified = [...discovered].filter((p) => !ROUTE_CLASSES.has(p));
  assert.deepEqual(unclassified, [], `unclassified routes — add them to ROUTE_CLASSES: ${unclassified.join(", ")}`);
  const stale = [...ROUTE_CLASSES.keys()].filter((p) => !discovered.has(p));
  assert.deepEqual(stale, [], `classified routes no longer in index.ts — remove them: ${stale.join(", ")}`);
});

test("every classification uses a known class", () => {
  for (const [route, cls] of ROUTE_CLASSES) {
    assert.ok(CLASSES.has(cls), `${route} uses unknown class ${cls}`);
  }
});

// Route -> contract-test linkage (). Classification alone only checks the
// path string; every routed path must also name the concrete tests that
// exercise its authorization contract. Each reference is
// "<file>.test.mjs: <exact test title>" and is verified below — a title that
// does not exist as a `test("...")` call in that file fails the suite, so a
// renamed or deleted covering test cannot silently drop coverage. Real-
// Postgres titles live in authz-*.test.mjs; mock-reader and domain titles
// live in the per-module suites (worker.test.mjs etc.). Write ops under a
// shared route pattern must each be reachable through a referenced test.
const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));

const ROUTE_CONTRACTS = new Map([
  ["/api/v1/public/shares/:param", ["authz-document-review-shares.test.mjs: review HTTP routes authenticate owner operations and bound public comments without leaking slugs"]],
  ["/api/v1/public/shares/:param/comments", ["authz-document-review-shares.test.mjs: review HTTP routes authenticate owner operations and bound public comments without leaking slugs"]],
  ["/api/v1/documents/:id/review_share", ["authz-document-review-shares.test.mjs: review HTTP routes authenticate owner operations and bound public comments without leaking slugs"]],
  ["/api/v1/documents/:id/review_comments/:id", ["authz-document-review-shares.test.mjs: review HTTP routes authenticate owner operations and bound public comments without leaking slugs"]],

  ["/api/v1/template-gallery", ["authz-project-templates.test.mjs: project templates enforce ownership, anonymous projection and atomic cloning"]],
  ["/api/v1/public/templates/:param", ["authz-project-templates.test.mjs: project templates enforce ownership, anonymous projection and atomic cloning"]],
  ["/api/v1/public/templates/:param/clone", ["authz-project-templates.test.mjs: project templates enforce ownership, anonymous projection and atomic cloning"]],
  ["/api/v1/projects/:id/template", ["authz-project-templates.test.mjs: project templates enforce ownership, anonymous projection and atomic cloning"]],
  ["/api/v1/projects/:id/template/preview", ["authz-project-templates.test.mjs: project templates enforce ownership, anonymous projection and atomic cloning"]],
  ["/api/v1/project-templates", ["authz-project-templates.test.mjs: project templates enforce ownership, anonymous projection and atomic cloning"]],
  ["/api/v1/project-templates/:param", ["authz-project-templates.test.mjs: project templates enforce ownership, anonymous projection and atomic cloning"]],
  ["/api/v1/events/:param", ["authz-event-registrations.test.mjs: publication is creator-only and disabled links stop working without losing seats"]],
  ["/api/v1/events/:param/registrations", ["authz-event-registrations.test.mjs: concurrent last seat, idempotence, cancellation, reactivation, cutoff and withdrawal"]],
  ["/api/v1/calendar/events/:id/registration", ["authz-event-registrations.test.mjs: publication is creator-only and disabled links stop working without losing seats"]],
  ["/api/v1/calendar-list-invites/:param/join", [
    "worker.test.mjs: calendar sharing requires authentication and handles invite and member operations",
    "authz-calendar-sharing.test.mjs: calendar invite management, simultaneous joins, revocation and repeat joins",
    "authz-http.test.mjs: calendar sharing: real writer preserves hidden labels and the capacity response",
  ]],
  ["/api/v1/calendar-list-invites/:param", [
    "worker.test.mjs: calendar sharing requires authentication and handles invite and member operations",
    "authz-calendar-sharing.test.mjs: calendar invite management, simultaneous joins, revocation and repeat joins",
    "authz-http.test.mjs: calendar sharing: real writer preserves hidden labels and the capacity response",
  ]],
  ["/api/v1/calendar/lists/:id/memos", [
    "authz-calendar-memos.test.mjs: calendar memos follow detail access and cannot escape through general memo features",
    "authz-http.test.mjs: calendar memos hide both targets from anonymous and unrelated callers",
  ]],
  ["/api/v1/calendar/events/:id/memos", [
    "authz-calendar-memos.test.mjs: calendar memos follow detail access and cannot escape through general memo features",
    "authz-http.test.mjs: calendar memos hide both targets from anonymous and unrelated callers",
  ]],
  ["/api/v1/calendar/lists/:id/members(?:/:id)?", [
    "worker.test.mjs: calendar sharing requires authentication and handles invite and member operations",
    "authz-calendar-sharing.test.mjs: calendar invite management, simultaneous joins, revocation and repeat joins",
    "authz-http.test.mjs: calendar sharing: real writer preserves hidden labels and the capacity response",
  ]],
  ["/api/v1/calendar/lists/:id/invite", [
    "worker.test.mjs: calendar sharing requires authentication and handles invite and member operations",
    "authz-calendar-sharing.test.mjs: calendar invite management, simultaneous joins, revocation and repeat joins",
    "authz-http.test.mjs: calendar sharing: real writer preserves hidden labels and the capacity response",
  ]],
  ["/api/v1/bot/context-pack", [
    "bot-context-pack.test.mjs: context API enforces browser authentication, origin and strict input",
    "authz-bot-style.test.mjs: context packs exclude protected, foreign and out-of-scope data under a live grant",
  ]],
  ["/api/v1/bot/style-settings", [
    "bot-style-http.test.mjs: style routes default hidden and require browser JWT, never cookies/delegated MCP token",
    "bot-style-http.test.mjs: style mutations require Origin, JSON, bounded body and no URL query before touching DB",
  ]],
  ["/api/v1/bot/(management)", [
    "bot-management.test.mjs: Bot management requires browser authentication for every operation",
    "bot-management.test.mjs: Bot management rejects Origin and oversized inputs before SQL and forwards only verified identity",
    "authz-bot-management.test.mjs: Bot management SQL lists and revokes only the browser owner and rejects account replacement",
  ]],
  ["/mcp", [
    "bot-mcp.test.mjs: context packs require new consent and request grants before any data SQL",
    "authz-bot-style.test.mjs: context packs exclude protected, foreign and out-of-scope data under a live grant",
    "bot-mcp.test.mjs: MCP read tools use DTOs and reject missing scopes and extra arguments before data SQL",
    "bot-auth.test.mjs: browser JWT and Bot credential cannot cross the two ingress boundaries",
    "bot-auth.test.mjs: missing or failed verifier stays closed without Supabase/provision fallback",
  ]],
  ["/up", ["worker.test.mjs: health is independent from auth and DB"]],
  ["/api/v1/health", ["worker.test.mjs: health is independent from auth and DB"]],
  ["/api/v1/_migration/session", [
    "worker.test.mjs: migration session verifies an authenticated Supabase token",
    "worker.test.mjs: migration session rejects missing and invalid claims",
  ]],

  ["/api/v1/posts", ["worker.test.mjs: public Post timeline is anonymous and forwards Rails-compatible filters and bounds"]],
  ["/api/v1/posts/:param", [
    "worker.test.mjs: public Post detail is anonymous and hides missing or draft slugs",
    "authz-contract.test.mjs: public post: published visible anonymously, draft is not",
  ]],
  ["/api/v1/profiles/:param", [
    "worker.test.mjs: public Profile is anonymous, decodes the username, and maps unknown profiles to 404",
    "authz-contract.test.mjs: public profile: resolves by username only",
  ]],
  ["/api/v1/people/invites/:param", [
    "worker.test.mjs: People invite preview is anonymous and maps unknown or malformed public ids",
    "authz-contract.test.mjs: people invite: resolves by public_id only",
  ]],

  ["/api/v1/project-invites/:param", [
    "authz-contract.test.mjs: project invite: non-owner member forbidden; preview public; join grants membership",
    "worker.test.mjs: project invite routes preserve Rails methods, public preview, and owner-only errors",
  ]],
  ["/api/v1/channel-invites/:param", [
    "authz-contract.test.mjs: channel invite: owner manages, preview public, join grants membership",
    "worker.test.mjs: channel invite routes preserve management, public preview, and authenticated join contracts",
  ]],
  ["/api/v1/project-invites/:param/join", [
    "authz-contract.test.mjs: project invite: non-owner member forbidden; preview public; join grants membership",
  ]],
  ["/api/v1/channel-invites/:param/join", [
    "authz-contract.test.mjs: channel invite: owner manages, preview public, join grants membership",
  ]],
  ["/api/v1/account/rejoin", [
    "worker.test.mjs: account rejoin requires auth and dispatches the session to the writer",
    "worker.test.mjs: a withdrawn email surfaces as rejoin_required so the client shows the recreate screen",
  ]],

  ["/api/v1/people/search", [
    "worker.test.mjs: People search authenticates and forwards the raw query",
    "authz-contract.test.mjs: people search: returns matching users for any authenticated caller",
  ]],
  ["/api/v1/events", [
    "events.test.mjs: parseEvents rejects non-array, empty, and oversized batches",
    "events.test.mjs: insertProductEvents writes one row per valid event and reports the count",
  ]],
  ["/api/v1/integrations/notion/oauth/start", [
    "worker.test.mjs: Notion OAuth start authenticates and returns a user-bound authorization URL",
    "notion-oauth.test.mjs: builds the Rails-compatible Notion authorization request",
  ]],
  ["/api/v1/integrations/notion/oauth/callback", [
    "worker.test.mjs: Notion OAuth callback forwards the authenticated subject and maps domain failures",
    "notion-oauth.test.mjs: exchanges a callback and upserts an encrypted connection without resetting sync settings",
  ]],
  ["/api/v1/integrations/google_calendar/oauth/start", [
    "worker.test.mjs: Google Calendar OAuth start authenticates and returns a user-bound authorization URL",
  ]],
  ["/api/v1/integrations/google_calendar/oauth/callback", [
    "worker.test.mjs: Google Calendar OAuth callback forwards the authenticated subject and maps domain failures",
    "google-calendar-oauth.test.mjs: exchanges a callback and upserts encrypted credentials",
  ]],

  ["/api/v1/me", [
    "worker.test.mjs: document show, markdown, and me profile/full routes authenticate",
    "documents.test.mjs: me profile returns serialize_user fields without cockpit aggregates",
  ]],
  ["/api/v1/account", [
    "worker.test.mjs: account deletion requires auth and the Rails confirmation before dispatching by subject",
    "account-writes.test.mjs: account deletion is scoped by authenticated subject and commits after deleting the user",
    "account-storage.test.mjs: withdrawal storage: deletes every own object in document-images and avatars; other users' objects stay",
    "account-storage.test.mjs: withdrawal storage: names outside the own path returned by the listing are never deleted",
  ]],
  ["/api/v1/onboarding", [
    "worker.test.mjs: Onboarding read authenticates and returns the current user state",
    "worker.test.mjs: Onboarding update authenticates, forwards the payload, and maps validation errors",
  ]],
  ["/api/v1/inbox", [
    "worker.test.mjs: global inbox authenticates and preserves the Rails envelope",
    "authz-contract.test.mjs: project inbox: member reads, outsider gets not-found",
  ]],
  ["/api/v1/dashboard", [
    "worker.test.mjs: dashboard authenticates and forwards lite mode",
    "dashboard.test.mjs: dashboard lite keeps daily reminders and projects for older Home clients",
    "dashboard.test.mjs: dashboard announcements_only skips aggregation and is not the old daily-record shape",
  ]],
  ["/api/v1/home/resume", [
    "home-resume.test.mjs: resolves priority order: scheduled_task > in_progress_task > last_opened",
  ]],
  ["/api/v1/focus_sessions", [
    "authz-contract.test.mjs: focus session list: scoped to caller",
    "worker.test.mjs: focus session read preserves channel and Rails boolean query options",
  ]],
  ["/api/v1/focus_sessions/:id/(pause|resume|complete)", [
    "authz-contract.test.mjs: focus session: transition restricted to owner",
    "worker.test.mjs: focus session writes preserve lifecycle envelopes and mapped conflicts",
  ]],
  ["/api/v1/calendar", [
    "authz-calendar-sharing.test.mjs: both authors see details once, participant and busy scopes stay independent, writes stay scoped",
    "authz-contract.test.mjs: calendar read: outsider sees only their own (empty) calendar",
    "worker.test.mjs: calendar read authenticates and forwards the requested range",
  ]],
  ["/api/v1/calendar/lists(?:/:id)?", [
    "authz-contract.test.mjs: calendar list/event: outsider cannot update, delete, or respond",
    "worker.test.mjs: calendar list writes preserve create, update, and replacement delete envelopes",
  ]],
  // Single events have no GET — write ops (POST/PATCH) are the implemented
  // boundary and are covered by the contract + router PATCH tests.
  ["/api/v1/calendar/events(?:/:id)?", [
    "authz-contract.test.mjs: calendar event update: outsider gets not-found",
    "authz-http.test.mjs: router: outsider and nonexistent id return the same 404 response",
    "worker.test.mjs: calendar event owner writes preserve create and update envelopes",
  ]],
  ["/api/v1/calendar/events/:id/respond", [
    "authz-contract.test.mjs: calendar list/event: outsider cannot update, delete, or respond",
    "calendar-response.test.mjs: calendar response updates only the authenticated participant",
  ]],
  ["/api/v1/calendar/events/:id/choose_slot", [
    "calendar-event-writes.test.mjs: choose slot confirms a candidate for the owner and notifies participants",
    "calendar-event-writes.test.mjs: choose slot hides the event from non-participants",
  ]],
  ["/api/v1/notifications", [
    "authz-contract.test.mjs: notification: outsider cannot mark read or delete; list scoped",
    "worker.test.mjs: notification routes authenticate and preserve Rails envelopes",
  ]],
  ["/api/v1/notifications/mark_all_read", [
    "authz-contract.test.mjs: notifications mark_all_read affects only the caller's rows",
  ]],
  ["/api/v1/notifications/:id", [
    "authz-contract.test.mjs: notification: outsider cannot mark read or delete; list scoped",
    "worker.test.mjs: notification writes reject invalid input and map missing records",
  ]],
  ["/api/v1/search", [
    "authz-search.test.mjs: search respects ownership, membership and content protection",
  ]],
  ["/api/v1/app_ai", [
    "app-ai.test.mjs: app AI requires authenticated browser, origin, strict input and private responses",
    "authz-bot-style.test.mjs: app AI consent is private and required before inference, including after withdrawal",
    "authz-bot-style.test.mjs: app AI excludes protected, derived, redacted, foreign and out-of-project sources",
  ]],
  ["/api/v1/journal_review", [
    "authz-journal-review.test.mjs: journal review scopes Tokyo aggregates and document metadata to the owner",
  ]],
  ["/api/v1/journal_entries(?:/:id)?", [
    "authz-contract.test.mjs: journal entry: owner reads/edits/deletes, outsider gets not-found",
    "authz-contract.test.mjs: journal list: scoped to caller",
    "worker.test.mjs: journal entry routes preserve list, summary, CRUD, and owner-scoped errors",
  ]],
  ["/api/v1/journal_reminder_preference", [
    "worker.test.mjs: journal reminder preference routes preserve read, partial update, and bad-request contracts",
    "journal-reminder-preferences.test.mjs: journal reminder preference reads only the authenticated user's settings",
  ]],
  ["/api/v1/push_subscriptions", [
    "authz-contract.test.mjs: push subscription: outsider cannot delete; list scoped",
  ]],
  ["/api/v1/push_subscriptions/test", [
    "event-reminders.test.mjs: deliverReminders batches subscriptions and deletes gone endpoints",
  ]],
  ["/api/v1/push_subscriptions/:id", [
    "authz-contract.test.mjs: push subscription: outsider cannot delete; list scoped",
  ]],
  ["/api/v1/follows", [
    "authz-contract.test.mjs: follow network: scoped to caller",
    "worker.test.mjs: Follow writes authenticate, create, delete, and map domain errors",
  ]],
  ["/api/v1/follows/:id", [
    "authz-contract.test.mjs: follows: cannot delete another user's follow",
    "worker.test.mjs: Follow writes authenticate, create, delete, and map domain errors",
  ]],
  ["/api/v1/follows/(following|followers|recommendations|search|relation)", [
    "authz-contract.test.mjs: follow network: scoped to caller",
    "worker.test.mjs: Follow reads authenticate and dispatch each read contract",
  ]],
  ["/api/v1/integrations/notion/connection", [
    "authz-contract.test.mjs: notion connection: caller sees only their own connection state",
    "worker.test.mjs: Notion connection read authenticates and returns only the serialized state",
    "worker.test.mjs: Notion connection writes forward the Rails envelope and map domain failures",
  ]],
  ["/api/v1/integrations/notion/sync", [
    "worker.test.mjs: Notion sync authenticates and returns counts with refreshed connection state",
    "notion-sync.test.mjs: sync follows every database cursor and creates non-empty Pages",
  ]],
  ["/api/v1/integrations/notion/push", [
    "worker.test.mjs: Notion Document push forwards the owner document and maps conflicts",
    "notion-document-push.test.mjs: push hides a document outside the authenticated owner boundary",
  ]],
  ["/api/v1/integrations/google_calendar/connection", [
    "authz-contract.test.mjs: google calendar connection: caller sees only their own connection state",
    "worker.test.mjs: Google Calendar connection read authenticates and returns only the serialized state",
    "worker.test.mjs: Google Calendar disconnect authenticates and returns the disconnected state",
  ]],
  ["/api/v1/integrations/google_calendar/events", [
    "worker.test.mjs: Google Calendar events forwards the range and maps integration or Google failures",
    "google-calendar-events.test.mjs: fetches and serializes timed and all-day events without refreshing a valid token",
  ]],
  ["/api/v1/projects/:id/invite", [
    "authz-contract.test.mjs: project invite: non-owner member forbidden; preview public; join grants membership",
  ]],
  ["/api/v1/memos/:id/delegate", [
    "worker.test.mjs: memo delegate authenticates and preserves the Rails created envelope",
    "memos.test.mjs: memo delegate rejects missing or foreign memos before locking task usage",
  ]],
  ["/api/v1/memos/:id/shares(?:/:id)?", [
    "authz-contract.test.mjs: memo: outsiders/sharees cannot update/delete; share management is owner-only",
    "memo-shares.test.mjs: memo share routes hide missing or foreign records behind 404",
  ]],

  ["/api/v1/projects/timeline", [
    "authz-contract.test.mjs: project timeline: owner and member see only accessible Projects and minimal Task fields",
    "worker.test.mjs: project timeline authenticates and dispatches only its dedicated GET route",
  ]],
  ["/api/v1/projects", [
    "authz-contract.test.mjs: project list/show: owner and member see the project, outsider gets nothing",
    "worker.test.mjs: project routes authenticate and preserve the Rails envelopes",
  ]],
  ["/api/v1/projects(?:/:id(/(?:tasks|inbox))?)?", [
    "authz-contract.test.mjs: project list/show: owner and member see the project, outsider gets nothing",
    "authz-contract.test.mjs: project update: owner edits, member is forbidden, outsider gets not-found",
    "authz-contract.test.mjs: project delete: owner-only — member and outsider get not-found",
    "authz-contract.test.mjs: project inbox: member reads, outsider gets not-found",
    "authz-contract.test.mjs: task list: project member sees tasks, outsider gets not-found",
    "authz-http.test.mjs: router: outsider and nonexistent id return the same 404 response",
    "authz-http.test.mjs: router: member reaches 403 on owner-only project update but 404 on delete",
  ]],
  ["/api/v1/projects/:id/board_order", [
    "authz-contract.test.mjs: board order: member reaches the lane check, outsider gets not-found",
    "worker.test.mjs: project board order requires auth and maps Rails lane errors",
  ]],
  ["/api/v1/projects/:id/status_options(?:/(reorder|\\d+))?", [
    "authz-contract.test.mjs: project status options: list and manage are owner-only",
    "worker.test.mjs: project status option routes preserve Rails methods and envelopes",
  ]],
  ["/api/v1/tasks", [
    "authz-contract.test.mjs: task list: project member sees tasks, outsider gets not-found",
    "worker.test.mjs: task index maps an inaccessible project filter to the Rails Japanese not-found contract",
  ]],
  // Every write op under this pattern is reachable: show/update/transition/
  // delete via the contract tests, approve/partial_approve/revise and
  // create/link/unlink document via the write-ops tests, plus the worker
  // suite's per-op envelope tests.
  ["/api/v1/tasks(?:/:id(/(?:transition|approve|partial_approve|revise|create_document|link_document|unlink_document))?)?", [
    "authz-contract.test.mjs: task: owner and project member can read; outsider gets not-found",
    "authz-contract.test.mjs: task: outsider cannot update, transition, or delete",
    "authz-contract.test.mjs: task write ops: outsider cannot approve, revise, or manage task documents",
    "authz-contract.test.mjs: task write ops: project member can materialize a task document",
    "authz-http.test.mjs: router: outsider and nonexistent id return the same 404 response",
    "worker.test.mjs: task approval maps the Rails not-waiting-approval contract",
    "worker.test.mjs: partial approval maps Rails section validation contracts",
    "worker.test.mjs: task revision maps the Rails blank-note contract",
    "worker.test.mjs: Task document routes dispatch create, link, and unlink writes",
  ]],
  ["/api/v1/content-protection", ["authz-bot-requests.test.mjs: content protection keeps only titles visible without fresh TOTP"]],
  ["/api/v1/documents/:id/revisions", ["authz-bot-document-append.test.mjs: document revisions enforce owner scope, conflicts and reversible restoration"]],
  ["/api/v1/documents/:id/revisions/:id", ["authz-bot-document-append.test.mjs: document revisions enforce owner scope, conflicts and reversible restoration"]],
  ["/api/v1/documents/:id/revisions/:id/restore", ["authz-bot-document-append.test.mjs: document revisions enforce owner scope, conflicts and reversible restoration"]],
  ["/api/v1/documents/:id/protection", ["authz-bot-requests.test.mjs: content protection keeps only titles visible without fresh TOTP"]],
  ["/api/v1/memos/:id/protection", ["authz-bot-requests.test.mjs: content protection keeps only titles visible without fresh TOTP"]],
  ["/api/v1/documents", [
    "authz-contract.test.mjs: document list: owner-only even for project members",
    "documents.test.mjs: document list binds owner visibility and does not use memberships",
    "documents.test.mjs: document list requires an owned project before filtering",
  ]],
  ["/api/v1/documents/import", [
    "authz-contract.test.mjs: document import: owner imports into own project; re-import skips; others cannot target the project",
    "document-import.test.mjs: importDocuments: a project the user does not own is not-found and nothing is inserted",
  ]],
  ["/api/v1/documents/import/quota", [
    "authz-contract.test.mjs: document import quota: usage counts only the owner's imports and the Markdown cap is per user",
    "document-import.test.mjs: GET /api/v1/documents/import/quota: requires auth and reads through the owner-scoped reader",
  ]],
  ["/api/v1/documents/link_index", [
    "authz-contract.test.mjs: document link index: owner-only even for project members",
    "documents.test.mjs: document link index is owner-scoped, returns no body, and only exposes obsidian paths",
  ]],
  ["/api/v1/documents(?:/:id(/(?:publish|markdown))?)?", [
    "authz-contract.test.mjs: document: owner reads; project member and outsider get not-found",
    "authz-contract.test.mjs: document: outsider cannot update, delete, or publish",
    "documents.test.mjs: document show is owner-scoped and includes detail fields",
    "documents.test.mjs: document markdown is owner-scoped and includes knowledge frontmatter",
    "document-writes.test.mjs: document publishing cannot expose another user's draft",
    "authz-http.test.mjs: router: outsider and nonexistent id return the same 404 response",
  ]],
  ["/api/v1/memos/search", [
    "worker.test.mjs: memo search authenticates before reading private terms and returns owner-scoped pages",
    "authz-http.test.mjs: memo search only returns the caller's stored memos even when shared",
  ]],
  ["/api/v1/memos(?:/:id)?", [
    "authz-contract.test.mjs: memo: owner/sharee/channel-member can read; outsider gets not-found",
    "authz-contract.test.mjs: memo: outsiders/sharees cannot update/delete; share management is owner-only",
    "authz-contract.test.mjs: memo list: owner and sharee see the memo, outsider sees nothing",
    "memos.test.mjs: missing or inaccessible memo detail is not found",
    "authz-http.test.mjs: router: outsider and nonexistent id return the same 404 response",
  ]],
  ["/api/v1/memos/:id/channels(?:/:id)?", [
    "authz-contract.test.mjs: memo channel attach: member cannot attach another user's memo",
    "memo-collaboration.test.mjs: memo Channel assignment owner-scopes the memo and filters to accessible Channels",
  ]],
  ["/api/v1/memos/:id/comments", [
    "authz-contract.test.mjs: memo comments: reader-scoped — outsider gets not-found",
    "memo-collaboration.test.mjs: memo comments are readable only by owner or direct share recipients",
  ]],
  ["/api/v1/channels(?:/:param(?:/(pin))?)?", [
    "authz-contract.test.mjs: channel: member reads, outsider gets not-found; writes are owner-only",
    "channels.test.mjs: channel show returns member role and hides inaccessible slugs as not found",
    "authz-http.test.mjs: router: channel member sees the channel but gets 403 on owner-only member add",
  ]],
  ["/api/v1/channels(?:/:param(?:/(memos))?)?", [
    "authz-contract.test.mjs: channel memos list: member reads, outsider gets not-found",
    "channels.test.mjs: channel memos exclude suggestions and hide private details from channel-only members",
  ]],
  ["/api/v1/channels/:param/members(?:/:id)?", [
    "authz-contract.test.mjs: channel member removal: only channel owner",
    "channels.test.mjs: channel member removal rejects the owner and scopes missing users to the channel",
    "authz-http.test.mjs: router: channel member sees the channel but gets 403 on owner-only member add",
  ]],
  ["/api/v1/channels/:param/focus_logs", [
    "authz-open-channels.test.mjs: focus logs require current membership and only the author can hide a finished session",
  ]],
  ["/api/v1/channels/:param/focus_logs/:id", [
    "authz-open-channels.test.mjs: focus logs require current membership and only the author can hide a finished session",
  ]],
  ["/api/v1/channels/:param/membership", [
    "authz-open-channels.test.mjs: members can leave and rejoin while open; closing keeps members and stops new joins",
    "worker.test.mjs: open channel routes authenticate and dispatch listing, joining and leaving",
  ]],
  ["/api/v1/open-channels", [
    "authz-open-channels.test.mjs: an open channel shows only its introduction before joining and its contents after",
    "worker.test.mjs: open channel routes authenticate and dispatch listing, joining and leaving",
  ]],
  ["/api/v1/open-channels/:param/join", [
    "authz-open-channels.test.mjs: channels stay invite-only unless the owner opens them, and only owners can change it",
    "authz-open-channels.test.mjs: a join that waits for the owner to close the channel is refused",
  ]],
  ["/api/v1/channels/:param/invite", [
    "authz-contract.test.mjs: channel invite: owner manages, preview public, join grants membership",
  ]],
]);

test("every classified route names the test that covers its contract", () => {
  const withoutContract = [...ROUTE_CLASSES.keys()].filter((route) => !ROUTE_CONTRACTS.has(route));
  assert.deepEqual(withoutContract, [],
    `routes without a covering test — add to ROUTE_CONTRACTS: ${withoutContract.join(", ")}`);
  const stale = [...ROUTE_CONTRACTS.keys()].filter((route) => !ROUTE_CLASSES.has(route));
  assert.deepEqual(stale, [], `contract entries for unclassified routes: ${stale.join(", ")}`);
});

// A contract reference is only real if the named test exists: resolve each
// "file.test.mjs: title" against the actual `test("...")` calls in the suite.
const titlesByFile = new Map();
function testTitles(file) {
  if (!titlesByFile.has(file)) {
    const source = readFileSync(path.join(TEST_DIR, file), "utf8");
    titlesByFile.set(file, new Set(
      [...source.matchAll(/test\(\s*"([^"]+)"/g)].map((m) => m[1]),
    ));
  }
  return titlesByFile.get(file);
}

test("every contract reference resolves to an existing test title", () => {
  const broken = [];
  for (const [route, refs] of ROUTE_CONTRACTS) {
    for (const ref of refs) {
      const match = /^([a-z0-9-]+\.test\.mjs): (.+)$/.exec(ref);
      if (!match) {
        broken.push(`${route}: unparseable reference "${ref}" (expected "file.test.mjs: test title")`);
        continue;
      }
      let titles;
      try {
        titles = testTitles(match[1]);
      } catch {
        broken.push(`${route}: ${match[1]} does not exist`);
        continue;
      }
      if (!titles.has(match[2])) {
        broken.push(`${route}: "${match[2]}" is not a test title in ${match[1]}`);
      }
    }
  }
  assert.deepEqual(broken, [], `dangling contract references:\n${broken.join("\n")}`);
});
