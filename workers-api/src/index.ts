import { collectUsage } from "./ai-usage.ts";
import { ReviewShareError } from "./document-review-shares.ts";
import { TemplateError, type TemplateAction } from "./project-templates.ts";
import { handleAppAI } from "./app-ai.ts";
import { parseSearch } from "./search.ts";
import { reviewRange } from "./journal-review.ts";
import { ProtectionError, requireProtectionAccess } from "./content-protection.ts";
import { ContentKeyError } from "./content-protection-codec.ts";
import { RegistrationError, type RegistrationAction } from "./calendar-registrations.ts";
import { CalendarMemoError, type CalendarMemoTarget } from "./calendar-memos.ts";
import { CalendarSharingError, type CalendarShareRequest } from "./calendar-sharing.ts";
import { handleBotStyleSettings } from "./bot-style-http.ts";
import { SheetUnavailableError, SheetConflictError } from "./document-sheets.ts";
import { authenticate, AuthenticationError, AuthenticationServiceUnavailableError } from "./auth.ts";
import { BOT_MANAGEMENT_PATH, handleBotManagement } from "./bot-management.ts";
import { BOT_REQUEST_PATH, handleBotRequests } from "./bot-request-http.ts";
import { handleBotMcp } from "./bot-mcp.ts";
import { corsHeaders, withCors } from "./cors.ts";
import { errorResponse, json, readJsonBody, readTextBody } from "./http.ts";
import { OVERNIGHT_CRON, scheduleOvernightWake } from "./bot-overnight-wake.ts";
import { scheduleJournalReminders } from "./journal-reminders.ts";
import { scheduleDraftChecks } from "./draft-quality.ts";
import { consumeContextBatch, scheduleContextIndex } from "./context-index.ts";
import { scheduleNotionSync } from "./notion-sync-cron.ts";
import { scheduleEventReminders } from "./event-reminders.ts";
import { scheduleProductEventsRetention } from "./product-events-retention.ts";
import { scheduleBotRequestRetention } from "./bot-requests-retention.ts";
import { scheduleWithdrawalStorageCleanup } from "./withdrawal-storage-cleanup.ts";
import { recordSecurityObservation, scheduleSecurityAlerts } from "./security-monitor.ts";
import { PushSubscriptionNotFoundError, PushSubscriptionValidationError } from "./push-subscriptions.ts";
import { webPushConfigured } from "./web-push.ts";
import {
  AccessibleProjectNotFoundError, DatabaseUnavailableError, decodeCursor, DocumentNotFoundError, DocumentConflictError, DocumentValidationError,
  OwnedProjectNotFoundError, ProjectBoardOrderError, ProjectForbiddenError, ProjectInviteForbiddenError, ProjectInviteNotFoundError,
  ProjectNotFoundError, ProjectValidationError, TaskNotFoundError, type ProjectReader,
  NotificationNotFoundError,
  MemoNotFoundError,
  MemoValidationError,
  MemoShareCreateDisabledError,
  MemoShareNotFoundError,
  MemoCollaborationNotFoundError,
  MemoCommentValidationError,
  CalendarListNotFoundError,
  CalendarListValidationError,
  CalendarParticipantNotFoundError,
  CalendarResponseRequestError,
  CalendarEventNotFoundError,
  CalendarEventValidationError,
  ChannelNotFoundError,
  ChannelForbiddenError,
  ChannelOrderError,
  ChannelValidationError,
  ChannelMemberNotFoundError,
  ChannelOwnerRequiredError,
  ChannelInviteForbiddenError,
  ChannelInviteNotFoundError,
  JournalReminderPreferenceRequestError,
  JournalEntryFilterError,
  JournalEntryNotFoundError,
  JournalEntryValidationError,
  FocusSessionActiveConflictError,
  FocusSessionInvalidTransitionError,
  FocusSessionNotFoundError,
  FocusSessionValidationError,
  FollowNotFoundError, FollowPeerNotFoundError, MeValidationError, OnboardingValidationError, PeopleInviteNotFoundError, PublicPostNotFoundError, PublicProfileNotFoundError, SelfFollowError,
  NotionPushConflictError,
  ProjectStatusOptionNotFoundError, ProjectStatusOptionOrderError, ProjectStatusOptionValidationError,
  TaskDocumentLinkError, TaskNotWaitingApprovalError, TaskRequestError, TaskRevisionNoteRequiredError, TaskSectionRevisionRequiredError, TaskStatusInvalidError, TaskStatusOptionInvalidError, TaskValidationError,
  AccountWithdrawnError, RejoinRequiredError, UserNotProvisionedError, withAnonymousReviewWriter, withAnonymousProjectReader, withProjectReader, withProjectWriter,
} from "./projects.ts";
import type { AuthenticatedSession, Env } from "./types.ts";
import { GoogleCalendarExternalError, GoogleCalendarIntegrationError, startGoogleCalendarOAuth } from "./google-calendar-oauth.ts";
import { GoogleCalendarEventsExternalError, GoogleCalendarEventsIntegrationError } from "./google-calendar-events.ts";
import { NotionExternalError, NotionIntegrationError, startNotionOAuth } from "./notion-oauth.ts";
import { NotionConnectionExternalError, NotionConnectionValidationError } from "./notion-connection-writes.ts";
import { AuthUserDeletionError, deleteAccountWithWriter, rejoinAccountWithWriter, WithdrawalInProgressError } from "./account-writes.ts";
import { StorageCleanupError } from "./account-storage.ts";
import { insertProductEvents, parseAnonymousId, parseEvents, withEventWriter } from "./events.ts";
import { apiRouteClass, limitRequest } from "./rate-limit.ts";
import { IDEMPOTENCY_KEY_MAX_LENGTH, requestFingerprint } from "./idempotency.ts";
import { parseVisitedParam } from "./home-resume.ts";

const ANONYMOUS_SESSION: AuthenticatedSession = { kind: "browser", subject: "", role: "authenticated", claims: {} };

type ReaderFactory = (env: Env, session: AuthenticatedSession) => ProjectReader | Promise<ProjectReader>;
type AccountDelete = (env: Env, subject: string, email?: string | null) => Promise<void>;
type AccountRejoin = (env: Env, session: AuthenticatedSession) => Promise<void>;
const UNAUTHORIZED_MESSAGE = "認証が必要です";

// Request body budgets: events has a fixed schema (at most 20 small entries)
// so it gets a tight cap; every other JSON endpoint shares a default that is
// bounded but still generous for the largest document/memo payloads.
const JSON_BODY_MAX_BYTES = 1_048_576;
// 取り込みは 50件 × 本文。クライアントは 1リクエスト 5MB 以下に分ける。
const DOCUMENT_IMPORT_BODY_MAX_BYTES = 6 * 1_048_576;
const EVENTS_BODY_MAX_BYTES = 65_536;

function integer(value: string | null, max: number, fallback?: number): number | undefined {
  if (value == null || value === "") return fallback;
  const normalized = value.trim();
  if (!/^[+-]?\d+$/.test(normalized)) return fallback;
  const parsed = BigInt(normalized.startsWith("+") ? normalized.slice(1) : normalized);
  if (parsed < 1n) return 1;
  if (parsed > BigInt(max)) return max;
  return Number(parsed);
}

function railsInteger(value: string | null, fallback: number, max: number): number {
  if (value == null) return fallback;
  const match = value.trimStart().match(/^[+-]?\d+/);
  const parsed = match ? Number(match[0]) : 0;
  return Math.min(Math.max(Number.isSafeInteger(parsed) ? parsed : max, 1), max);
}

function booleanParam(value: string | null): boolean {
  if (value == null) return false;
  switch (value.trim().toLowerCase()) {
    case "true":
    case "1":
    case "t":
    case "on":
      return true;
    default:
      return false;
  }
}

function railsBoolean(value: unknown): boolean | undefined {
  if (value == null || value === "") return undefined;
  if (value === false || value === 0) return false;
  if (typeof value === "string" && ["0", "f", "false", "off"].includes(value.toLowerCase())) return false;
  return true;
}

function present(value: string | null): boolean {
  return value != null && value.trim() !== "";
}

function textParam(value: string | null): string | undefined {
  return value?.trim() || undefined;
}

function allParams(url: URL, key: string): string[] {
  return [...url.searchParams.getAll(`${key}[]`), ...url.searchParams.getAll(key)];
}

function inviteToken(raw: string): string {
  try { return decodeURIComponent(raw); }
  catch { return raw; }
}

const PRIVATE_CONTENT = { "cache-control": "private, no-store" };

function contentDetail(payload: unknown) {
  const data = payload as { document?: { locked?: boolean }; memo?: { locked?: boolean }; locked?: boolean };
  if (data?.locked || data?.document?.locked || data?.memo?.locked) {
    return json({ ...data, error: { code: "protection_locked", message: "認証アプリで再認証してください。" } }, 403, PRIVATE_CONTENT);
  }
  return json(payload, 200, PRIVATE_CONTENT);
}

function migratedReadError(error: unknown): Response | null {
  if (error instanceof ReviewShareError) return errorResponse(error.code,error.message,error.status);
  if (error instanceof ProtectionError) return errorResponse(error.code, error.message, error.status);
  if (error instanceof ContentKeyError) return errorResponse("protection_unavailable", error.message, 503);
  if (error instanceof AuthenticationServiceUnavailableError) return errorResponse("service_unavailable", error.message, 503);
  if (error instanceof AuthenticationError) return errorResponse("unauthorized", UNAUTHORIZED_MESSAGE, 401);
  if (error instanceof UserNotProvisionedError || error instanceof AccountWithdrawnError) return errorResponse("unauthorized", UNAUTHORIZED_MESSAGE, 401);
  if (error instanceof RejoinRequiredError) return errorResponse("rejoin_required", "アカウントを作り直してください", 409);
  if (error instanceof AuthUserDeletionError) return errorResponse("service_unavailable", error.message, 503);
  if (error instanceof WithdrawalInProgressError) return errorResponse("conflict", "退会の処理を実行中です。しばらくしてからもう一度お試しください", 409);
  if (error instanceof StorageCleanupError) return errorResponse("service_unavailable", "退会の処理を完了できませんでした。しばらくしてからもう一度お試しください", 503);
  if (error instanceof ProjectNotFoundError) return errorResponse("not_found", "Project not found", 404);
  if (error instanceof ProjectForbiddenError) return errorResponse("project_forbidden", error.message, 403);
  if (error instanceof ProjectInviteForbiddenError) return errorResponse("project_invite_forbidden", error.message, 403);
  if (error instanceof ProjectInviteNotFoundError) return errorResponse("not_found", error.message, 404);
  if (error instanceof ProjectBoardOrderError) return errorResponse(error.code, error.message, 422);
  if (error instanceof ProjectStatusOptionOrderError) return errorResponse("project_status_option_order_invalid", error.message, 422);
  if (error instanceof ProjectStatusOptionNotFoundError) return errorResponse("not_found", error.message, 404);
  if (error instanceof ProjectStatusOptionValidationError) return json({ error: { code: "validation_failed", message: error.message, details: error.details } }, 422);
  if (error instanceof ProjectValidationError) return json({ error: { code: "validation_failed", message: error.message, details: error.details } }, 422);
  if (error instanceof OwnedProjectNotFoundError) return errorResponse("not_found", error.message, 404);
  if (error instanceof DocumentNotFoundError) return errorResponse("not_found", error.message, 404);
  if (error instanceof SheetUnavailableError) return errorResponse("sheet_unavailable",error.message,503);
  if (error instanceof SheetConflictError) return errorResponse("sheet_revision_conflict",error.message,409);
  if (error instanceof DocumentConflictError) return errorResponse("document_conflict", error.message, 409);
  if (error instanceof DocumentValidationError) return json({ error: { code: "validation_failed", message: error.message, details: error.details } }, 422);
  if (error instanceof AccessibleProjectNotFoundError) return errorResponse("not_found", error.message, 404);
  if (error instanceof TaskNotFoundError) return errorResponse("not_found", error.message, 404);
  if (error instanceof NotificationNotFoundError) return errorResponse("not_found", error.message, 404);
  if (error instanceof MemoNotFoundError) return errorResponse("not_found", error.message, 404);
  if (error instanceof ChannelNotFoundError) return errorResponse("not_found", "Channel not found", 404);
  if (error instanceof ChannelForbiddenError) return errorResponse("forbidden", "Channelの所有者だけが変更できます", 403);
  if (error instanceof ChannelOrderError) return errorResponse("invalid_channel_order", "所有しているChannelだけ並び替えできます", 422);
  if (error instanceof ChannelValidationError) return json({ error: { code: "validation_failed", message: error.message, details: error.details } }, 422);
  if (error instanceof ChannelMemberNotFoundError) return errorResponse("not_found", "Channel member not found", 404);
  if (error instanceof ChannelOwnerRequiredError) return errorResponse("owner_required", "Channelの所有者は削除できません", 422);
  if (error instanceof ChannelInviteForbiddenError) return errorResponse("channel_invite_forbidden", error.message, 403);
  if (error instanceof ChannelInviteNotFoundError) return errorResponse("not_found", error.message, 404);
  if (error instanceof JournalReminderPreferenceRequestError) return errorResponse("bad_request", error.message, 400);
  if (error instanceof PushSubscriptionNotFoundError) return errorResponse("not_found", error.message, 404);
  if (error instanceof PushSubscriptionValidationError) return errorResponse("bad_request", error.message, 400);
  if (error instanceof JournalEntryFilterError) return errorResponse("invalid_parameter", error.message, 400);
  if (error instanceof JournalEntryNotFoundError) return errorResponse("not_found", error.message, 404);
  if (error instanceof JournalEntryValidationError) return json({ error: { code: "validation_failed", message: error.message, details: error.details } }, 422);
  if (error instanceof FocusSessionNotFoundError) return errorResponse("not_found", "Focus session not found", 404);
  if (error instanceof FocusSessionActiveConflictError) return errorResponse("focus_already_active", "すでに集中セッションが進行中です", 422);
  if (error instanceof FocusSessionInvalidTransitionError) return errorResponse("invalid_focus_transition", "この集中セッションは更新できません", 409);
  if (error instanceof FocusSessionValidationError) return json({ error: { code: "validation_failed", message: error.message, details: error.details } }, 422);
  if (error instanceof MemoShareNotFoundError) return errorResponse("not_found", error.message, 404);
  if (error instanceof MemoShareCreateDisabledError) return errorResponse("memo_share_create_disabled", error.message, 410);
  if (error instanceof MemoCollaborationNotFoundError) return errorResponse("not_found", error.message, 404);
  if (error instanceof MemoCommentValidationError) return json({ error: { code: "validation_failed", message: error.message, details: { body: [error.message] } } }, 422);
  if (error instanceof CalendarListNotFoundError) return errorResponse("not_found", error.message, 404);
  if (error instanceof CalendarListValidationError) return json({ error: { code: "validation_failed", message: error.message, details: error.details } }, 422);
  if (error instanceof CalendarParticipantNotFoundError) return errorResponse("not_found", error.message, 404);
  if (error instanceof CalendarResponseRequestError) return errorResponse("bad_request", error.message, 400);
  if (error instanceof CalendarEventNotFoundError) return errorResponse("not_found", error.message, 404);
  if (error instanceof CalendarEventValidationError) return json({ error: { code: "validation_failed", message: error.message, details: error.details } }, 422);
  if (error instanceof MemoValidationError) return json({ error: { code: "validation_failed", message: error.message, details: { memo_text: ["can't be blank"] } } }, 422);
  if (error instanceof TaskNotWaitingApprovalError) return errorResponse("task_not_waiting_approval", error.message, 422);
  if (error instanceof TaskValidationError) return json({ error: { code: "validation_failed", message: error.message, details: error.details } }, 422);
  if (error instanceof TaskRequestError) return errorResponse("bad_request", error.message, 400);
  if (error instanceof TaskRevisionNoteRequiredError) return errorResponse("task_revision_note_required", error.message, 422);
  if (error instanceof TaskSectionRevisionRequiredError) return errorResponse("task_section_revision_required", error.message, 422);
  if (error instanceof TaskStatusInvalidError) return errorResponse("task_status_invalid", error.message, 422);
  if (error instanceof TaskStatusOptionInvalidError) return errorResponse("task_status_option_invalid", error.message, 422);
  if (error instanceof TaskDocumentLinkError) return errorResponse("task_materialize_document_failed", error.message, 422);
  if (error instanceof DatabaseUnavailableError) return errorResponse("service_unavailable", "Database service is unavailable", 503);
  return null;
}

async function route(request: Request, env: Env, readerFactory?: ReaderFactory, accountDelete: AccountDelete = deleteAccountWithWriter, accountRejoin: AccountRejoin = rejoinAccountWithWriter, ctx?: WaitUntilContext): Promise<Response> {
  const { pathname } = new URL(request.url);

  if (pathname === "/api/v1/app_ai" && request.method !== "OPTIONS") return handleAppAI(request, env);
  if (pathname === "/api/v1/bot/style-settings" && request.method !== "OPTIONS") return handleBotStyleSettings(request, env);
  if ((pathname === "/api/v1/bot/context-pack" || BOT_REQUEST_PATH.test(pathname)) && request.method !== "OPTIONS") return handleBotRequests(request, env, undefined, undefined, ctx);
  if (BOT_MANAGEMENT_PATH.test(pathname) && request.method !== "OPTIONS") return handleBotManagement(request, env);
  if (pathname === "/mcp") return handleBotMcp(request, env);

  if (request.method === "OPTIONS") {
    const headers = corsHeaders(request, env);
    return headers ? new Response(null, { status: 204, headers }) : errorResponse("forbidden", "Origin is not allowed", 403);
  }

  if (request.method === "GET" && (pathname === "/up" || pathname === "/api/v1/health")) {
    return json({ status: "ok" });
  }

  if (request.method === "GET" && pathname === "/api/v1/posts") {
    try {
      const url = new URL(request.url);
      const following = url.searchParams.get("scope") === "following";
      let followingSubject: string | undefined;
      if (following && request.headers.has("authorization")) {
        try { followingSubject = (await authenticate(request, env)).subject; } catch { followingSubject = undefined; }
      }
      const read = async (callback: (reader: ProjectReader) => Promise<unknown>) => readerFactory
        ? callback(await readerFactory(env, ANONYMOUS_SESSION)) : withAnonymousProjectReader(env, callback);
      return json(await read((reader) => reader.listPublicPosts({
        page: railsInteger(url.searchParams.get("page"), 1, Number.MAX_SAFE_INTEGER),
        perPage: railsInteger(url.searchParams.get("per_page"), 24, 48),
        postFormat: textParam(url.searchParams.get("post_format")), q: url.searchParams.get("q") ?? undefined,
        ...(followingSubject ? { followingSubject } : {}),
      })));
    } catch (error) {
      if (error instanceof DatabaseUnavailableError) return errorResponse("service_unavailable", "Database service is unavailable", 503);
      throw error;
    }
  }

  const publicReview = pathname.match(/^\/api\/v1\/public\/shares\/([^/]+)$/);
  const publicReviewComment = pathname.match(/^\/api\/v1\/public\/shares\/([^/]+)\/comments$/);
  const reviewOwner = pathname.match(/^\/api\/v1\/documents\/(\d+)\/review_share$/);
  const reviewCommentOwner = pathname.match(/^\/api\/v1\/documents\/(\d+)\/review_comments\/(\d+)$/);
  if (publicReview || publicReviewComment || reviewOwner || reviewCommentOwner) {
    const headers = { "Cache-Control":"private, no-store", "X-Robots-Tag":"noindex" };
    const privateResponse = (response: Response) => { for (const [key,value] of Object.entries(headers)) response.headers.set(key,value); return response; };
    try {
      if (publicReview && request.method==="GET") {
        const read = (reader: ProjectReader) => reader.publicReviewShare(publicReview[1]!);
        return json(readerFactory ? await read(await readerFactory(env,ANONYMOUS_SESSION)) : await withAnonymousProjectReader(env,read),200,headers);
      }
      if (publicReviewComment && request.method==="POST") {
        const slug = publicReviewComment[1]!;
        if (!/^[A-Za-z0-9]{24}$/.test(slug)) throw new ReviewShareError();
        const subject = request.headers.has("authorization") ? (await authenticate(request,env)).subject : null;
        for (const key of [`review-comment:${slug}:${request.headers.get("cf-connecting-ip") ?? "unknown"}`,`review-comment:${slug}`]) {
          const limited = await limitRequest(env.RATE_LIMIT_EVENTS,key,"review-comment");
          if (limited) return privateResponse(limited);
        }
        const input = await readJsonBody(request,16_384);
        if (input instanceof Response) return privateResponse(input);
        const write = (writer: ProjectReader) => writer.postReviewComment(slug,input,subject);
        return json(readerFactory ? await write(await readerFactory(env,ANONYMOUS_SESSION)) : await withAnonymousReviewWriter(env,write),201,headers);
      }
      const owner = reviewOwner ?? reviewCommentOwner;
      if (owner && (reviewOwner ? ["GET","POST","PATCH","DELETE"] : ["PATCH","DELETE"]).includes(request.method)) {
        const session = await authenticate(request,env);
        const revokeShare = Boolean(reviewOwner && request.method === "DELETE");
        const input = revokeShare || ["POST","PATCH"].includes(request.method)
          ? await readJsonBody(request,4096,revokeShare) : undefined;
        if (input instanceof Response) return privateResponse(input);
        const run = (reader: ProjectReader) => reader.reviewShare({id:owner[1]!,method:request.method,commentId:reviewCommentOwner?.[2],input});
        const data = readerFactory ? await run(await readerFactory(env,session)) : request.method==="GET"
          ? await withProjectReader(env,session,run) : await withProjectWriter(env,session,run);
        return json(data,200,headers);
      }
      throw new ReviewShareError();
    } catch (error) {
      const mapped = migratedReadError(error);
      if (mapped) return privateResponse(mapped);
      throw error;
    }
  }

  const published = pathname.match(/^\/api\/v1\/public\/templates\/([^/]+)$/);
  const cloneTemplate = pathname.match(/^\/api\/v1\/public\/templates\/([^/]+)\/clone$/);
  const template = pathname.match(/^\/api\/v1\/projects\/(\d+)\/template$/);
  const preview = pathname.match(/^\/api\/v1\/projects\/(\d+)\/template\/preview$/);
  const gallery = pathname === "/api/v1/template-gallery";
  const orphans = pathname === "/api/v1/project-templates";
  const orphan = pathname.match(/^\/api\/v1\/project-templates\/([^/]+)$/);
  if (gallery || published || cloneTemplate || template || preview || orphans || orphan) {
    const headers = { "Cache-Control": "private, no-store", "X-Robots-Tag": "noindex" };
    try {
      const method = request.method;
      if (published && method === "GET") {
        const read = (reader: ProjectReader) => reader.projectTemplate({ kind: "public", slug: published[1]! });
        const data = readerFactory ? await read(await readerFactory(env, ANONYMOUS_SESSION))
          : await withAnonymousProjectReader(env, read);
        return json(data, 200, headers);
      }
      const session = await authenticate(request, env);
      if (gallery && method === "GET") {
        const read = (reader: ProjectReader) => reader.projectTemplate({ kind: "gallery", query: new URL(request.url).searchParams });
        const page = readerFactory ? await read(await readerFactory(env, session)) : await withProjectReader(env, session, read);
        return json(page, 200, headers);
      }
      let action: TemplateAction;
      if (cloneTemplate && method === "POST") {
        const key = request.headers.get("Idempotency-Key") ?? "";
        if (key.length > IDEMPOTENCY_KEY_MAX_LENGTH) return errorResponse("bad_request", "Idempotency-Key is too long", 400);
        action = { kind: "clone", slug: cloneTemplate[1]!, key };
      } else if (orphans && method === "GET") {
        action = { kind: "orphans" };
      } else {
        const input = ["PATCH","PUT","POST"].includes(method) ? await readJsonBody(request, JSON_BODY_MAX_BYTES) : undefined;
        if (input instanceof Response) return input;
        if (template && ["GET","PATCH","PUT","DELETE"].includes(method)) {
          action = { kind: "manage", projectId: template[1]!, method, input };
        } else if (preview && method === "POST") {
          action = { kind: "manage", projectId: preview[1]!, method, input };
        } else if (orphan && ["PATCH","DELETE"].includes(method)) {
          action = { kind: "orphan", slug: orphan[1]!, method, input };
        } else throw new TemplateError();
      }
      const result = readerFactory ? await (await readerFactory(env, session)).projectTemplate(action)
        : await withProjectWriter(env, session, writer => writer.projectTemplate(action));
      return result instanceof Response ? result : json(result, 200, headers);
    } catch (error) {
      if (error instanceof TemplateError) {
        const code = error.status === 404 ? "not_found" : error.status === 429 ? "rate_limited"
          : error.status === 409 ? "preview_changed" : "validation_failed";
        return json({ error: { code, message: error.message } }, error.status, headers);
      }
      const mapped = migratedReadError(error);
      if (mapped) return mapped;
      throw error;
    }
  }

  // Keep the anonymous projection separate even when a browser sends credentials.
  const publicEvent = pathname.match(/^\/api\/v1\/events\/([^/]+)$/);
  const seat = pathname.match(/^\/api\/v1\/events\/([^/]+)\/registrations$/);
  const settings = pathname.match(/^\/api\/v1\/calendar\/events\/(\d+)\/registration$/);
  if ((publicEvent && request.method === "GET") || (seat && ["GET","POST","DELETE"].includes(request.method))
      || (settings && ["GET","PATCH"].includes(request.method))) {
    try {
      const headers = { "Cache-Control": "private, no-store", "X-Robots-Tag": "noindex" };
      if (publicEvent) {
        const read = (reader: ProjectReader) => reader.eventRegistration({ kind: "public", slug: publicEvent[1]! });
        const data = readerFactory ? await read(await readerFactory(env, ANONYMOUS_SESSION))
          : await withAnonymousProjectReader(env, read);
        return json(data, 200, headers);
      }
      const session = await authenticate(request, env);
      let action: RegistrationAction;
      if (settings) {
        action = { kind: "settings", id: settings[1]! };
        if (request.method === "PATCH") {
          const body = await readJsonBody(request, JSON_BODY_MAX_BYTES);
          if (body instanceof Response) return body;
          action.input = body ?? null;
        }
      } else {
        action = { kind: request.method === "GET" ? "mine" : request.method === "POST" ? "register" : "cancel", slug: seat![1]! };
      }
      const data = readerFactory ? await (await readerFactory(env, session)).eventRegistration(action)
        : await withProjectWriter(env, session, writer => writer.eventRegistration(action));
      return json(data, 200, headers);
    } catch (error) {
      if (error instanceof RegistrationError) return errorResponse(error.code, error.message, error.status);
      const mapped = migratedReadError(error);
      if (mapped) return mapped;
      throw error;
    }
  }

  const publicPost = pathname.match(/^\/api\/v1\/posts\/([^/]+)$/);
  if (request.method === "GET" && publicPost) {
    try {
      const read = async (callback: (reader: ProjectReader) => Promise<unknown>) => readerFactory
        ? callback(await readerFactory(env, ANONYMOUS_SESSION)) : withAnonymousProjectReader(env, callback);
      return json(await read((reader) => reader.getPublicPost(inviteToken(publicPost[1]!))));
    } catch (error) {
      if (error instanceof PublicPostNotFoundError) return errorResponse("not_found", "Post not found", 404);
      if (error instanceof DatabaseUnavailableError) return errorResponse("service_unavailable", "Database service is unavailable", 503);
      throw error;
    }
  }

  const publicProfile = pathname.match(/^\/api\/v1\/profiles\/([^/]+)$/);
  if (request.method === "GET" && publicProfile) {
    try {
      const read = async (callback: (reader: ProjectReader) => Promise<unknown>) => readerFactory
        ? callback(await readerFactory(env, ANONYMOUS_SESSION)) : withAnonymousProjectReader(env, callback);
      return json(await read((reader) => reader.getPublicProfile(decodeURIComponent(publicProfile[1]!))));
    } catch (error) {
      if (error instanceof PublicProfileNotFoundError) return errorResponse("not_found", "Profile not found", 404);
      if (error instanceof URIError) return errorResponse("bad_request", "Invalid profile username", 400);
      if (error instanceof DatabaseUnavailableError) return errorResponse("service_unavailable", "Database service is unavailable", 503);
      throw error;
    }
  }

  const peopleInvite = pathname.match(/^\/api\/v1\/people\/invites\/([^/]+)$/);
  if (request.method === "GET" && peopleInvite) {
    try {
      const read = async (callback: (reader: ProjectReader) => Promise<unknown>) => readerFactory
        ? callback(await readerFactory(env, ANONYMOUS_SESSION)) : withAnonymousProjectReader(env, callback);
      return json(await read((reader) => reader.getPeopleInvite(decodeURIComponent(peopleInvite[1]!))));
    } catch (error) {
      if (error instanceof PeopleInviteNotFoundError) return errorResponse("not_found", "Invite not found", 404);
      if (error instanceof URIError) return errorResponse("bad_request", "Invalid public id", 400);
      if (error instanceof DatabaseUnavailableError) return errorResponse("service_unavailable", "Database service is unavailable", 503);
      throw error;
    }
  }

  if (request.method === "GET" && pathname === "/api/v1/people/search") {
    try {
      const session = await authenticate(request, env);
      const url = new URL(request.url);
      const run = async (callback: (reader: ProjectReader) => Promise<unknown>) => readerFactory
        ? callback(await readerFactory(env, session))
        : withProjectReader(env, session, callback);
      return json(await run((reader) => reader.searchPeople(url.searchParams.get("q") ?? undefined)));
    } catch (error) {
      const mapped = migratedReadError(error);
      if (mapped) return mapped;
      throw error;
    }
  }

  if (request.method === "GET" && pathname === "/api/v1/onboarding") {
    try {
      const session = await authenticate(request, env);
      const run = async (callback: (reader: ProjectReader) => Promise<unknown>) => readerFactory
        ? callback(await readerFactory(env, session)) : withProjectReader(env, session, callback);
      return json(await run((reader) => reader.onboarding()));
    } catch (error) { const mapped = migratedReadError(error); if (mapped) return mapped; throw error; }
  }

  if (request.method === "GET" && pathname === "/api/v1/integrations/notion/connection") {
    try {
      const session = await authenticate(request, env);
      const run = async (callback: (reader: ProjectReader) => Promise<unknown>) => readerFactory
        ? callback(await readerFactory(env, session)) : withProjectReader(env, session, callback);
      return json(await run((reader) => reader.notionConnection()));
    } catch (error) { const mapped = migratedReadError(error); if (mapped) return mapped; throw error; }
  }

  if ((request.method === "POST" || request.method === "PATCH") && pathname === "/api/v1/integrations/notion/connection") {
    try {
      const session = await authenticate(request, env);
      let body: unknown; body = await readJsonBody(request, JSON_BODY_MAX_BYTES); if (body instanceof Response) return body;
      const root = body && typeof body === "object" ? body as Record<string, unknown> : {};
      const input = root.notion_connection && typeof root.notion_connection === "object"
        ? root.notion_connection as Record<string, unknown> : {};
      const run = async (callback: (writer: ProjectReader) => Promise<unknown>) => readerFactory
        ? callback(await readerFactory(env, session)) : withProjectWriter(env, session, callback);
      return json(await run((writer) => request.method === "POST"
        ? writer.connectNotion(input, env)
        : writer.updateNotionConnection(input, env)));
    } catch (error) {
      if (error instanceof NotionConnectionValidationError) return errorResponse("notion_integration_error", error.message, 422);
      if (error instanceof NotionConnectionExternalError) return errorResponse("notion_api_error", error.message, 502);
      const mapped = migratedReadError(error); if (mapped) return mapped; throw error;
    }
  }

  if (request.method === "GET" && pathname === "/api/v1/integrations/google_calendar/connection") {
    try {
      const session = await authenticate(request, env);
      const run = async (callback: (reader: ProjectReader) => Promise<unknown>) => readerFactory
        ? callback(await readerFactory(env, session)) : withProjectReader(env, session, callback);
      return json(await run((reader) => reader.googleCalendarConnection()));
    } catch (error) { const mapped = migratedReadError(error); if (mapped) return mapped; throw error; }
  }

  if (request.method === "DELETE" && pathname === "/api/v1/integrations/google_calendar/connection") {
    try {
      const session = await authenticate(request, env);
      const run = async (callback: (writer: ProjectReader) => Promise<unknown>) => readerFactory
        ? callback(await readerFactory(env, session)) : withProjectWriter(env, session, callback);
      return json(await run((writer) => writer.disconnectGoogleCalendarConnection()));
    } catch (error) { const mapped = migratedReadError(error); if (mapped) return mapped; throw error; }
  }

  if (request.method === "POST" && pathname === "/api/v1/integrations/google_calendar/oauth/start") {
    try {
      const session = await authenticate(request, env);
      return json(await startGoogleCalendarOAuth(session.subject, env));
    } catch (error) {
      if (error instanceof GoogleCalendarIntegrationError) return errorResponse("google_calendar_integration_error", error.message, 422);
      const mapped = migratedReadError(error); if (mapped) return mapped; throw error;
    }
  }

  if (request.method === "POST" && pathname === "/api/v1/integrations/google_calendar/oauth/callback") {
    try {
      const session = await authenticate(request, env);
      let body: unknown; body = await readJsonBody(request, JSON_BODY_MAX_BYTES); if (body instanceof Response) return body;
      const root = body && typeof body === "object" ? body as Record<string, unknown> : {};
      const oauth = root.google_calendar_oauth && typeof root.google_calendar_oauth === "object"
        ? root.google_calendar_oauth as Record<string, unknown> : {};
      const run = async (callback: (writer: ProjectReader) => Promise<unknown>) => readerFactory
        ? callback(await readerFactory(env, session)) : withProjectWriter(env, session, callback);
      return json(await run((writer) => writer.completeGoogleCalendarOAuth(session.subject, oauth, env)));
    } catch (error) {
      if (error instanceof GoogleCalendarIntegrationError) return errorResponse("google_calendar_integration_error", error.message, 422);
      if (error instanceof GoogleCalendarExternalError) return errorResponse("google_calendar_api_error", error.message, 502);
      const mapped = migratedReadError(error); if (mapped) return mapped; throw error;
    }
  }

  if (request.method === "GET" && pathname === "/api/v1/integrations/google_calendar/events") {
    try {
      const session = await authenticate(request, env);
      const url = new URL(request.url);
      const run = async (callback: (writer: ProjectReader) => Promise<unknown>) => readerFactory
        ? callback(await readerFactory(env, session)) : withProjectWriter(env, session, callback);
      return json(await run((writer) => writer.listGoogleCalendarEvents({
        startAt: url.searchParams.get("start_at") ?? undefined,
        endAt: url.searchParams.get("end_at") ?? undefined,
      }, env)));
    } catch (error) {
      if (error instanceof GoogleCalendarEventsIntegrationError) return errorResponse("google_calendar_integration_error", error.message, 422);
      if (error instanceof GoogleCalendarEventsExternalError) return errorResponse("google_calendar_api_error", error.message, 502);
      const mapped = migratedReadError(error); if (mapped) return mapped; throw error;
    }
  }

  if (request.method === "POST" && pathname === "/api/v1/integrations/notion/oauth/start") {
    try {
      const session = await authenticate(request, env);
      return json(await startNotionOAuth(session.subject, env));
    } catch (error) {
      if (error instanceof NotionIntegrationError) return errorResponse("notion_integration_error", error.message, 422);
      const mapped = migratedReadError(error); if (mapped) return mapped; throw error;
    }
  }

  if (request.method === "POST" && pathname === "/api/v1/integrations/notion/sync") {
    try {
      const session = await authenticate(request, env);
      const run = async (callback: (writer: ProjectReader) => Promise<unknown>) => readerFactory
        ? callback(await readerFactory(env, session)) : withProjectWriter(env, session, callback);
      return json(await run((writer) => writer.syncNotion(env)));
    } catch (error) {
      if (error instanceof NotionConnectionValidationError) return errorResponse("notion_integration_error", error.message, 422);
      if (error instanceof NotionConnectionExternalError) return errorResponse("notion_api_error", error.message, 502);
      const mapped = migratedReadError(error); if (mapped) return mapped; throw error;
    }
  }

  if (request.method === "POST" && pathname === "/api/v1/integrations/notion/push") {
    try {
      const session = await authenticate(request, env);
      let body: unknown; body = await readJsonBody(request, JSON_BODY_MAX_BYTES); if (body instanceof Response) return body;
      const root = body && typeof body === "object" ? body as Record<string, unknown> : {};
      const input = root.notion_push && typeof root.notion_push === "object" ? root.notion_push as Record<string, unknown> : {};
      const documentId = String(input.document_id ?? "");
      if (!/^\d+$/.test(documentId)) return errorResponse("bad_request", "param is missing or the value is empty: notion_push", 400);
      const run = async (callback: (writer: ProjectReader) => Promise<unknown>) => readerFactory
        ? callback(await readerFactory(env, session)) : withProjectWriter(env, session, callback);
      return json(await run((writer) => writer.pushNotionDocument(documentId, env)));
    } catch (error) {
      if (error instanceof NotionPushConflictError) return errorResponse("notion_push_conflict", error.message, 409);
      if (error instanceof NotionConnectionValidationError) return errorResponse("notion_integration_error", error.message, 422);
      if (error instanceof NotionConnectionExternalError) return errorResponse("notion_api_error", error.message, 502);
      const mapped = migratedReadError(error); if (mapped) return mapped; throw error;
    }
  }

  if (request.method === "POST" && pathname === "/api/v1/integrations/notion/oauth/callback") {
    try {
      const session = await authenticate(request, env);
      let body: unknown; body = await readJsonBody(request, JSON_BODY_MAX_BYTES); if (body instanceof Response) return body;
      const root = body && typeof body === "object" ? body as Record<string, unknown> : {};
      const oauth = root.notion_oauth && typeof root.notion_oauth === "object"
        ? root.notion_oauth as Record<string, unknown> : {};
      const run = async (callback: (writer: ProjectReader) => Promise<unknown>) => readerFactory
        ? callback(await readerFactory(env, session)) : withProjectWriter(env, session, callback);
      return json(await run((writer) => writer.completeNotionOAuth(session.subject, oauth, env)));
    } catch (error) {
      if (error instanceof NotionIntegrationError) return errorResponse("notion_integration_error", error.message, 422);
      if (error instanceof NotionExternalError) return errorResponse("notion_api_error", error.message, 502);
      const mapped = migratedReadError(error); if (mapped) return mapped; throw error;
    }
  }

  if (request.method === "DELETE" && pathname === "/api/v1/integrations/notion/connection") {
    try {
      const session = await authenticate(request, env);
      const run = async (callback: (writer: ProjectReader) => Promise<unknown>) => readerFactory
        ? callback(await readerFactory(env, session)) : withProjectWriter(env, session, callback);
      return json(await run((writer) => writer.disconnectNotionConnection()));
    } catch (error) { const mapped = migratedReadError(error); if (mapped) return mapped; throw error; }
  }

  if (request.method === "PATCH" && pathname === "/api/v1/onboarding") {
    try {
      const session = await authenticate(request, env);
      let body: unknown; body = await readJsonBody(request, JSON_BODY_MAX_BYTES); if (body instanceof Response) return body;
      const run = async (callback: (writer: ProjectReader) => Promise<unknown>) => readerFactory
        ? callback(await readerFactory(env, session)) : withProjectWriter(env, session, callback);
      return json(await run((writer) => writer.updateOnboarding(body && typeof body === "object" ? body as Record<string, unknown> : {})));
    } catch (error) {
      if (error instanceof OnboardingValidationError) return json({ error: { code: "validation_failed", message: error.message, details: error.details } }, 422);
      const mapped = migratedReadError(error); if (mapped) return mapped; throw error;
    }
  }

  const followRead = pathname.match(/^\/api\/v1\/follows\/(following|followers|recommendations|search|relation)$/);
  if (request.method === "GET" && followRead) {
    try {
      const session = await authenticate(request, env);
      const url = new URL(request.url);
      const run = async (callback: (reader: ProjectReader) => Promise<unknown>) => readerFactory
        ? callback(await readerFactory(env, session)) : withProjectReader(env, session, callback);
      const action = followRead[1]!;
      if (action === "following" || action === "followers") return json(await run((reader) => reader.followNetwork(action)));
      if (action === "recommendations") return json(await run((reader) => reader.followRecommendations()));
      if (action === "search") return json(await run((reader) => reader.searchFollowCandidates(url.searchParams.get("q") ?? undefined)));
      return json(await run((reader) => reader.followRelation(url.searchParams.get("username") ?? undefined)));
    } catch (error) {
      if (error instanceof FollowPeerNotFoundError) return errorResponse("user_not_found", "ユーザーが見つかりません", 404);
      const mapped = migratedReadError(error);
      if (mapped) return mapped;
      throw error;
    }
  }

  if (request.method === "POST" && pathname === "/api/v1/follows") {
    try {
      const session = await authenticate(request, env);
      let body: unknown; body = await readJsonBody(request, JSON_BODY_MAX_BYTES); if (body instanceof Response) return body;
      const run = async (callback: (writer: ProjectReader) => Promise<unknown>) => readerFactory
        ? callback(await readerFactory(env, session)) : withProjectWriter(env, session, callback);
      return json(await run((writer) => writer.createFollow(body && typeof body === "object" ? body as Record<string, unknown> : {})), 201);
    } catch (error) {
      if (error instanceof SelfFollowError) return errorResponse("self_follow_not_allowed", "自分自身はフォローできません", 422);
      if (error instanceof FollowNotFoundError) return errorResponse("not_found", "User not found", 404);
      const mapped = migratedReadError(error); if (mapped) return mapped; throw error;
    }
  }

  const followDelete = pathname.match(/^\/api\/v1\/follows\/(\d+)$/);
  if (request.method === "DELETE" && followDelete) {
    try {
      const session = await authenticate(request, env);
      const run = async (callback: (writer: ProjectReader) => Promise<unknown>) => readerFactory
        ? callback(await readerFactory(env, session)) : withProjectWriter(env, session, callback);
      await run((writer) => writer.deleteFollow(followDelete[1]!)); return new Response(null, { status: 204 });
    } catch (error) {
      if (error instanceof FollowNotFoundError) return errorResponse("not_found", "Follow not found", 404);
      const mapped = migratedReadError(error); if (mapped) return mapped; throw error;
    }
  }

  if (request.method === "GET" && pathname === "/api/v1/_migration/session") {
    try {
      const session = await authenticate(request, env);
      return json({ session: { subject: session.subject, role: session.role } });
    } catch (error) {
      if (error instanceof AuthenticationServiceUnavailableError) {
        return errorResponse("service_unavailable", error.message, 503);
      }
      return errorResponse("unauthorized", UNAUTHORIZED_MESSAGE, 401);
    }
  }

  if (request.method === "GET" && pathname === "/api/v1/inbox") {
    try {
      const session = await authenticate(request, env);
      const run = async (callback: (reader: ProjectReader) => Promise<unknown>) => readerFactory
        ? callback(await readerFactory(env, session))
        : withProjectReader(env, session, callback);
      return json(await run((reader) => reader.globalInbox()));
    } catch (error) {
      const mapped = migratedReadError(error);
      if (mapped) return mapped;
      throw error;
    }
  }

  if (request.method === "GET" && pathname === "/api/v1/dashboard") {
    try {
      const session = await authenticate(request, env);
      const url = new URL(request.url);
      const run = async (callback: (reader: ProjectReader) => Promise<unknown>) => readerFactory
        ? callback(await readerFactory(env, session))
        : withProjectReader(env, session, callback);
      return json(await run((reader) => reader.dashboard({
        lite: booleanParam(url.searchParams.get("lite")),
        announcementsOnly: booleanParam(url.searchParams.get("announcements_only")),
      })));
    } catch (error) {
      const mapped = migratedReadError(error);
      if (mapped) return mapped;
      throw error;
    }
  }

  if (request.method === "GET" && pathname === "/api/v1/home/resume") {
    try {
      const session = await authenticate(request, env);
      const url = new URL(request.url);
      const run = async (callback: (reader: ProjectReader) => Promise<unknown>) => readerFactory
        ? callback(await readerFactory(env, session))
        : withProjectReader(env, session, callback);
      const parsed = parseVisitedParam(url.searchParams.getAll("visited"));
      return json(await run((reader) => reader.homeResume({ visited: parsed.visited, invalidVisited: parsed.invalid })));
    } catch (error) {
      const mapped = migratedReadError(error);
      if (mapped) return mapped;
      throw error;
    }
  }

  if (request.method === "GET" && pathname === "/api/v1/focus_sessions") {
    try {
      const session = await authenticate(request, env);
      const url = new URL(request.url);
      const run = async (callback: (reader: ProjectReader) => Promise<unknown>) => readerFactory
        ? callback(await readerFactory(env, session))
        : withProjectReader(env, session, callback);
      const rawSummary = railsBoolean(url.searchParams.get("include_summary"));
      return json(await run((reader) => reader.focusSessions({
        channelSlug: textParam(url.searchParams.get("channel_slug")), includeSummary: rawSummary ?? true,
      })));
    } catch (error) {
      const mapped = migratedReadError(error);
      if (mapped) return mapped;
      throw error;
    }
  }

  if (request.method === "POST" && pathname === "/api/v1/focus_sessions") {
    try {
      const session = await authenticate(request, env);
      let body: unknown;
      body = await readJsonBody(request, JSON_BODY_MAX_BYTES); if (body instanceof Response) return body;
      const input = body && typeof body === "object" ? body as Record<string, unknown> : {};
      const write = async (callback: (writer: ProjectReader) => Promise<unknown>) => readerFactory
        ? callback(await readerFactory(env, session)) : withProjectWriter(env, session, callback);
      return json(await write((writer) => writer.createFocusSession(input)), 201);
    } catch (error) { const mapped = migratedReadError(error); if (mapped) return mapped; throw error; }
  }

  const focusTransition = pathname.match(/^\/api\/v1\/focus_sessions\/(\d+)\/(pause|resume|complete)$/);
  if (request.method === "PATCH" && focusTransition) {
    try {
      const session = await authenticate(request, env);
      const write = async (callback: (writer: ProjectReader) => Promise<unknown>) => readerFactory
        ? callback(await readerFactory(env, session)) : withProjectWriter(env, session, callback);
      const body = focusTransition[2] === "complete" ? await readJsonBody(request, JSON_BODY_MAX_BYTES, true) : {};
      if (body instanceof Response) return body;
      if (!body || typeof body !== "object" || Array.isArray(body)) return errorResponse("bad_request", "Invalid JSON object", 400);
      return json(await write((writer) => writer.transitionFocusSession(
        focusTransition[1]!, focusTransition[2]! as "pause" | "resume" | "complete",
        (body as Record<string, unknown>).completion_note,
      )));
    } catch (error) { const mapped = migratedReadError(error); if (mapped) return mapped; throw error; }
  }

  if (request.method === "GET" && pathname === "/api/v1/calendar") {
    try {
      const session = await authenticate(request, env);
      const url = new URL(request.url);
      const run = async (callback: (writer: ProjectReader) => Promise<unknown>) => readerFactory
        ? callback(await readerFactory(env, session)) : withProjectWriter(env, session, callback);
      return json(await run((writer) => writer.calendar({
        startAt: textParam(url.searchParams.get("start_at")), endAt: textParam(url.searchParams.get("end_at")),
        projectId: textParam(url.searchParams.get("project_id")),
      })));
    } catch (error) { const mapped = migratedReadError(error); if (mapped) return mapped; throw error; }
  }

  const listMemos = pathname.match(/^\/api\/v1\/calendar\/lists\/(\d+)\/memos$/);
  const eventMemos = pathname.match(/^\/api\/v1\/calendar\/events\/(\d+)\/memos$/);
  if ((listMemos || eventMemos) && (request.method === "GET" || request.method === "POST")) {
    try {
      const session = await authenticate(request, env);
      const target: CalendarMemoTarget = listMemos
        ? { kind: "lists", id: listMemos[1]! } : { kind: "events", id: eventMemos![1]! };
      let input: unknown;
      if (request.method === "POST") {
        const body = await readJsonBody(request, JSON_BODY_MAX_BYTES);
        if (body instanceof Response) return body;
        input = body && typeof body === "object" && "memo" in body ? body.memo ?? null : null;
      }
      const result = readerFactory ? await (await readerFactory(env, session)).calendarMemos(target, input)
        : await withProjectWriter(env, session, writer => writer.calendarMemos(target, input));
      return json(result, request.method === "POST" ? 201 : 200, { "Cache-Control": "private, no-store" });
    } catch (error) {
      if (error instanceof AuthenticationError) return errorResponse("not_found", new CalendarMemoError().message, 404);
      if (error instanceof CalendarMemoError) {
        const code = error.status === 503 ? "service_unavailable" : error.status === 422 ? "validation_failed" : "not_found";
        return errorResponse(code, error.message, error.status);
      }
      const mapped = migratedReadError(error);
      if (mapped) return mapped;
      throw error;
    }
  }

  const listInvite = pathname.match(/^\/api\/v1\/calendar\/lists\/(\d+)\/invite$/);
  const listMembers = pathname.match(/^\/api\/v1\/calendar\/lists\/(\d+)\/members(?:\/(\d+))?$/);
  const previewList = pathname.match(/^\/api\/v1\/calendar-list-invites\/([^/]+)$/);
  const joinList = pathname.match(/^\/api\/v1\/calendar-list-invites\/([^/]+)\/join$/);
  if (listInvite || listMembers || previewList || joinList) {
    try {
      const session = await authenticate(request, env);
      const method = request.method;
      let operation: CalendarShareRequest;
      if (listInvite && (method === "GET" || method === "POST" || method === "DELETE")) {
        operation = { action: method === "GET" ? "invite" : method === "POST" ? "create" : "revoke", id: listInvite[1]! };
      } else if (listMembers && method === "GET" && !listMembers[2]) {
        operation = { action: "members", id: listMembers[1]! };
      } else if (listMembers && method === "DELETE" && listMembers[2]) {
        operation = { action: "remove", id: listMembers[1]!, userId: listMembers[2] };
      } else if (previewList && method === "GET") {
        operation = { action: "preview", token: previewList[1]! };
      } else if (joinList && method === "POST") {
        operation = { action: "join", token: joinList[1]! };
      } else throw new CalendarSharingError();
      // calendar_lists is only available to the calendar writer, including reads.
      const result = readerFactory ? await (await readerFactory(env, session)).shareCalendar(operation)
        : await withProjectWriter(env, session, writer => writer.shareCalendar(operation));
      return json(result, operation.action === "create" ? 201 : 200, { "Cache-Control": "private, no-store" });
    } catch (error) {
      if (error instanceof CalendarSharingError) {
        const code = error.status === 409 ? "calendar_full" : error.status === 503 ? "service_unavailable" : "not_found";
        return errorResponse(code, error.message, error.status);
      }
      const mapped = migratedReadError(error);
      if (mapped) return mapped;
      throw error;
    }
  }

  const calendarList = pathname.match(/^\/api\/v1\/calendar\/lists(?:\/(\d+))?$/);
  if (calendarList && (request.method === "POST" || request.method === "PATCH" || request.method === "DELETE")) {
    try {
      const session = await authenticate(request, env);
      const write = async (callback: (writer: ProjectReader) => Promise<unknown>) => readerFactory
        ? callback(await readerFactory(env, session)) : withProjectWriter(env, session, callback);
      if (request.method === "DELETE" && calendarList[1]) return json(await write((writer) => writer.deleteCalendarList(calendarList[1]!)));
      let body: unknown;
      body = await readJsonBody(request, JSON_BODY_MAX_BYTES); if (body instanceof Response) return body;
      const input = body && typeof body === "object" ? (body as { calendar_list?: unknown }).calendar_list : null;
      if (!input || typeof input !== "object") return errorResponse("bad_request", "calendar_list is required", 400);
      if (request.method === "POST" && !calendarList[1]) return json(await write((writer) => writer.createCalendarList(input as Record<string, unknown>)), 201);
      if (request.method === "PATCH" && calendarList[1]) return json(await write((writer) => writer.updateCalendarList(calendarList[1]!, input as Record<string, unknown>)));
      return errorResponse("not_found", "Not Found", 404);
    } catch (error) { const mapped = migratedReadError(error); if (mapped) return mapped; throw error; }
  }

  const calendarResponse = pathname.match(/^\/api\/v1\/calendar\/events\/(\d+)\/respond$/);
  if (request.method === "PATCH" && calendarResponse) {
    try {
      const session = await authenticate(request, env);
      let body: unknown; body = await readJsonBody(request, JSON_BODY_MAX_BYTES); if (body instanceof Response) return body;
      const event = body && typeof body === "object" ? (body as { calendar_event?: unknown }).calendar_event : null;
      if (!event || typeof event !== "object") return errorResponse("bad_request", "calendar_event is required", 400);
      const write = async (callback: (writer: ProjectReader) => Promise<unknown>) => readerFactory
        ? callback(await readerFactory(env, session)) : withProjectWriter(env, session, callback);
      return json(await write((writer) => writer.respondToCalendarEvent(calendarResponse[1]!, (event as { response_status?: unknown }).response_status)));
    } catch (error) { const mapped = migratedReadError(error); if (mapped) return mapped; throw error; }
  }

  const calendarSlot = pathname.match(/^\/api\/v1\/calendar\/events\/(\d+)\/choose_slot$/);
  if (request.method === "POST" && calendarSlot) {
    try {
      const session = await authenticate(request, env);
      let body: unknown; body = await readJsonBody(request, JSON_BODY_MAX_BYTES); if (body instanceof Response) return body;
      const event = body && typeof body === "object" ? (body as { calendar_event?: unknown }).calendar_event : null;
      if (!event || typeof event !== "object") return errorResponse("bad_request", "calendar_event is required", 400);
      const write = async (callback: (writer: ProjectReader) => Promise<unknown>) => readerFactory
        ? callback(await readerFactory(env, session)) : withProjectWriter(env, session, callback);
      return json(await write((writer) => writer.chooseCalendarEventSlot(calendarSlot[1]!, (event as { start_at?: unknown }).start_at, env)));
    } catch (error) { const mapped = migratedReadError(error); if (mapped) return mapped; throw error; }
  }

  const calendarEvent = pathname.match(/^\/api\/v1\/calendar\/events(?:\/(\d+))?$/);
  if (calendarEvent && (request.method === "POST" || request.method === "PATCH")) {
    try {
      const session = await authenticate(request, env);
      let body: unknown; body = await readJsonBody(request, JSON_BODY_MAX_BYTES); if (body instanceof Response) return body;
      const input = body && typeof body === "object" ? (body as { calendar_event?: unknown }).calendar_event : null;
      if (!input || typeof input !== "object") return errorResponse("bad_request", "calendar_event is required", 400);
      const write = async (callback: (writer: ProjectReader) => Promise<unknown>) => readerFactory
        ? callback(await readerFactory(env, session)) : withProjectWriter(env, session, callback);
      if (request.method === "POST" && !calendarEvent[1]) return json(await write((writer) => writer.createCalendarEvent(input as Record<string, unknown>, env)), 201);
      if (request.method === "PATCH" && calendarEvent[1]) return json(await write((writer) => writer.updateCalendarEvent(calendarEvent[1]!, input as Record<string, unknown>, env)));
      return errorResponse("not_found", "Not Found", 404);
    } catch (error) { const mapped = migratedReadError(error); if (mapped) return mapped; throw error; }
  }

  if (request.method === "GET" && pathname === "/api/v1/notifications") {
    try {
      const session = await authenticate(request, env);
      const run = async (callback: (reader: ProjectReader) => Promise<unknown>) => readerFactory
        ? callback(await readerFactory(env, session))
        : withProjectReader(env, session, callback);
      return json(await run((reader) => reader.notifications()));
    } catch (error) {
      const mapped = migratedReadError(error);
      if (mapped) return mapped;
      throw error;
    }
  }

  if (pathname === "/api/v1/search" && request.method === "GET") {
    try {
      const session = await authenticate(request, env);
      const params = parseSearch(new URL(request.url).searchParams);
      if (!params) return errorResponse("invalid_parameter", "Invalid search parameters", 400);
      const read = (reader: ProjectReader) => reader.search(params);
      const data = readerFactory ? await read(await readerFactory(env, session)) : await withProjectReader(env, session, read);
      return json(data, 200, { "cache-control": "private, no-store" });
    } catch (error) { const mapped = migratedReadError(error); if (mapped) return mapped; throw error; }
  }

  if (pathname === "/api/v1/journal_review" && request.method === "GET") {
    try {
      const session = await authenticate(request, env);
      const range = reviewRange(new URL(request.url).searchParams);
      const read = (reader: ProjectReader) => reader.journalReview(range);
      const data = readerFactory ? await read(await readerFactory(env, session)) : await withProjectReader(env, session, read);
      return json(data, 200, { "cache-control": "private, no-store" });
    } catch (error) { const mapped = migratedReadError(error); if (mapped) return mapped; throw error; }
  }

  const journalEntry = pathname.match(/^\/api\/v1\/journal_entries(?:\/(\d+))?$/);
  if (journalEntry && ["GET", "POST", "PATCH", "DELETE"].includes(request.method)) {
    try {
      const session = await authenticate(request, env);
      const run = async (callback: (reader: ProjectReader) => Promise<unknown>) => readerFactory
        ? callback(await readerFactory(env, session))
        : request.method === "GET" ? withProjectReader(env, session, callback) : withProjectWriter(env, session, callback);
      if (request.method === "GET" && journalEntry[1]) return json(await run((reader) => reader.getJournalEntry(journalEntry[1]!)));
      if (request.method === "GET") {
        const url = new URL(request.url);
        const input = Object.fromEntries(["date", "from", "to", "mode", "summary"]
          .flatMap((key) => url.searchParams.has(key) ? [[key, url.searchParams.get(key)!]] : []));
        return json(await run((reader) => reader.listJournalEntries(input)));
      }
      if (request.method === "DELETE" && journalEntry[1]) {
        await run((writer) => writer.deleteJournalEntry(journalEntry[1]!));
        return new Response(null, { status: 204 });
      }
      let body: unknown;
      body = await readJsonBody(request, JSON_BODY_MAX_BYTES); if (body instanceof Response) return body;
      const input = body && typeof body === "object" ? (body as { journal_entry?: unknown }).journal_entry : undefined;
      if (!input || typeof input !== "object" || Array.isArray(input)) return errorResponse("bad_request", "param is missing or the value is empty: journal_entry", 400);
      if (request.method === "POST" && !journalEntry[1]) {
        const key = request.headers.get("Idempotency-Key");
        if (key && key.length > IDEMPOTENCY_KEY_MAX_LENGTH) return errorResponse("bad_request", "Idempotency-Key is too long", 400);
        if (key) return await run((writer) => writer.createJournalEntryIdempotent(
          key, { method: "POST", path: pathname, fingerprint: requestFingerprint(input) }, input as Record<string, unknown>,
        )) as Response;
        return json(await run((writer) => writer.createJournalEntry(input as Record<string, unknown>)), 201);
      }
      if (request.method === "PATCH" && journalEntry[1]) return json(await run((writer) => writer.updateJournalEntry(journalEntry[1]!, input as Record<string, unknown>)));
      return errorResponse("not_found", "Not Found", 404);
    } catch (error) { const mapped = migratedReadError(error); if (mapped) return mapped; throw error; }
  }

  if (pathname === "/api/v1/journal_reminder_preference" && (request.method === "GET" || request.method === "PATCH")) {
    try {
      const session = await authenticate(request, env);
      const run = async (callback: (reader: ProjectReader) => Promise<unknown>) => readerFactory
        ? callback(await readerFactory(env, session))
        : request.method === "GET" ? withProjectReader(env, session, callback) : withProjectWriter(env, session, callback);
      if (request.method === "GET") return json(await run((reader) => reader.getJournalReminderPreference()));
      let body: unknown;
      body = await readJsonBody(request, JSON_BODY_MAX_BYTES); if (body instanceof Response) return body;
      const reminder = body && typeof body === "object" ? (body as { reminder?: unknown }).reminder : undefined;
      if (!reminder || typeof reminder !== "object" || Array.isArray(reminder)) {
        return errorResponse("bad_request", "param is missing or the value is empty: reminder", 400);
      }
      return json(await run((writer) => writer.updateJournalReminderPreference(reminder as { enabled?: unknown; time?: unknown })));
    } catch (error) { const mapped = migratedReadError(error); if (mapped) return mapped; throw error; }
  }

  const pushSubscription = pathname.match(/^\/api\/v1\/push_subscriptions\/(\d+)$/);
  const isPushRoute = pathname === "/api/v1/push_subscriptions"
    || pathname === "/api/v1/push_subscriptions/test" || Boolean(pushSubscription);
  if (isPushRoute && ["GET", "POST", "DELETE"].includes(request.method)) {
    try {
      const session = await authenticate(request, env);
      const run = async (callback: (writer: ProjectReader) => Promise<unknown>) => readerFactory
        ? callback(await readerFactory(env, session)) : withProjectWriter(env, session, callback);
      if (request.method === "GET" && pathname === "/api/v1/push_subscriptions") {
        const result = await run((writer) => writer.listPushSubscriptions()) as { subscriptions: unknown };
        return json({ ...result, configured: webPushConfigured(env) });
      }
      if (request.method === "DELETE" && pushSubscription) {
        await run((writer) => writer.deletePushSubscription(pushSubscription[1]!));
        return new Response(null, { status: 204 });
      }
      if (request.method === "POST" && pathname === "/api/v1/push_subscriptions/test") {
        if (!webPushConfigured(env)) {
          return errorResponse("service_unavailable", "プッシュ通知がサーバー側で未設定です", 503);
        }
        return json(await run((writer) => writer.sendTestPushNotifications(env)));
      }
      if (request.method === "POST" && pathname === "/api/v1/push_subscriptions") {
        let body: unknown;
        body = await readJsonBody(request, JSON_BODY_MAX_BYTES); if (body instanceof Response) return body;
        const input = body && typeof body === "object" ? (body as { subscription?: unknown }).subscription : undefined;
        if (!input || typeof input !== "object" || Array.isArray(input)) {
          return errorResponse("bad_request", "param is missing or the value is empty: subscription", 400);
        }
        return json(await run((writer) => writer.upsertPushSubscription(input)), 201);
      }
    } catch (error) { const mapped = migratedReadError(error); if (mapped) return mapped; throw error; }
  }

  const managedChannelInvite = pathname.match(/^\/api\/v1\/channels\/([^/]+)\/invite$/);
  if (managedChannelInvite && ["GET", "POST", "DELETE"].includes(request.method)) {
    try {
      const session = await authenticate(request, env);
      const slug = inviteToken(managedChannelInvite[1]!);
      const run = async (callback: (reader: ProjectReader) => Promise<unknown>) => readerFactory
        ? callback(await readerFactory(env, session))
        : request.method === "GET" ? withProjectReader(env, session, callback) : withProjectWriter(env, session, callback);
      if (request.method === "GET") return json(await run((reader) => reader.getChannelInvite(slug)));
      if (request.method === "POST") return json(await run((writer) => writer.createChannelInvite(slug)), 201);
      await run((writer) => writer.deleteChannelInvite(slug));
      return new Response(null, { status: 204 });
    } catch (error) { const mapped = migratedReadError(error); if (mapped) return mapped; throw error; }
  }

  const publicChannelInvite = pathname.match(/^\/api\/v1\/channel-invites\/([^/]+)$/);
  if (request.method === "GET" && publicChannelInvite) {
    try {
      const token = inviteToken(publicChannelInvite[1]!);
      const run = async (callback: (reader: ProjectReader) => Promise<unknown>) => readerFactory
        ? callback(await readerFactory(env, ANONYMOUS_SESSION)) : withAnonymousProjectReader(env, callback);
      return json(await run((reader) => reader.getChannelInvitePreview(token)));
    } catch (error) { const mapped = migratedReadError(error); if (mapped) return mapped; throw error; }
  }

  const joinChannel = pathname.match(/^\/api\/v1\/channel-invites\/([^/]+)\/join$/);
  if (request.method === "POST" && joinChannel) {
    try {
      const session = await authenticate(request, env);
      const token = inviteToken(joinChannel[1]!);
      const run = async (callback: (writer: ProjectReader) => Promise<unknown>) => readerFactory
        ? callback(await readerFactory(env, session)) : withProjectWriter(env, session, callback);
      return json(await run((writer) => writer.joinChannelInvite(token)));
    } catch (error) { const mapped = migratedReadError(error); if (mapped) return mapped; throw error; }
  }

  const openChannels = pathname.match(/^\/api\/v1\/open-channels$/);
  if (request.method === "GET" && openChannels) {
    try {
      const session = await authenticate(request, env);
      const url = new URL(request.url);
      const run = async (callback: (reader: ProjectReader) => Promise<unknown>) => readerFactory
        ? callback(await readerFactory(env, session)) : withProjectReader(env, session, callback);
      return json(await run((reader) => reader.listOpenChannels({
        page: integer(url.searchParams.get("page"), 2147483647, 1)!,
        perPage: integer(url.searchParams.get("per_page"), 100, 20)!,
      })));
    } catch (error) { const mapped = migratedReadError(error); if (mapped) return mapped; throw error; }
  }

  const joinOpen = pathname.match(/^\/api\/v1\/open-channels\/([^/]+)\/join$/);
  const ownMembership = pathname.match(/^\/api\/v1\/channels\/([^/]+)\/membership$/);
  if ((joinOpen && request.method === "POST") || (ownMembership && request.method === "DELETE")) {
    try {
      const session = await authenticate(request, env);
      const run = async (callback: (writer: ProjectReader) => Promise<unknown>) => readerFactory
        ? callback(await readerFactory(env, session)) : withProjectWriter(env, session, callback);
      if (joinOpen) return json(await run((writer) => writer.joinOpenChannel(inviteToken(joinOpen[1]!))));
      await run((writer) => writer.leaveChannel(inviteToken(ownMembership![1]!)));
      return new Response(null, { status: 204 });
    } catch (error) { const mapped = migratedReadError(error); if (mapped) return mapped; throw error; }
  }

  const channelMembers = pathname.match(/^\/api\/v1\/channels\/([^/]+)\/members(?:\/(\d+))?$/);
  if (channelMembers && ["GET", "POST", "DELETE"].includes(request.method)) {
    try {
      const session = await authenticate(request, env);
      const run = async (callback: (reader: ProjectReader) => Promise<unknown>) => readerFactory
        ? callback(await readerFactory(env, session))
        : request.method === "GET" ? withProjectReader(env, session, callback) : withProjectWriter(env, session, callback);
      const slug = inviteToken(channelMembers[1]!);
      if (request.method === "GET" && !channelMembers[2]) return json(await run((reader) => reader.listChannelMembers(slug)));
      if (request.method === "DELETE" && channelMembers[2]) {
        await run((writer) => writer.removeChannelMember(slug, channelMembers[2]!));
        return new Response(null, { status: 204 });
      }
      if (request.method === "POST" && !channelMembers[2]) {
        let body: unknown; body = await readJsonBody(request, JSON_BODY_MAX_BYTES); if (body instanceof Response) return body;
        if (!body || typeof body !== "object") return errorResponse("bad_request", "username is required", 400);
        const publicId = textParam(String((body as { public_id?: unknown }).public_id ?? ""));
        const username = textParam(String((body as { username?: unknown }).username ?? ""));
        if (!publicId && !username) return errorResponse("bad_request", "username is required", 400);
        return json(await run((writer) => writer.addChannelMember(slug, { publicId, username })), 201);
      }
      return errorResponse("not_found", "Not Found", 404);
    } catch (error) { const mapped = migratedReadError(error); if (mapped) return mapped; throw error; }
  }

  const channelWrite = pathname.match(/^\/api\/v1\/channels(?:\/([^/]+)(?:\/(pin))?)?$/);
  if (channelWrite && ["POST", "PATCH", "DELETE"].includes(request.method)) {
    try {
      const session = await authenticate(request, env);
      const write = async (callback: (writer: ProjectReader) => Promise<unknown>) => readerFactory
        ? callback(await readerFactory(env, session)) : withProjectWriter(env, session, callback);
      if (request.method === "DELETE" && channelWrite[1] && !channelWrite[2]) {
        await write((writer) => writer.deleteChannel(inviteToken(channelWrite[1]!)));
        return new Response(null, { status: 204 });
      }
      let body: unknown; body = await readJsonBody(request, JSON_BODY_MAX_BYTES); if (body instanceof Response) return body;
      if (request.method === "PATCH" && channelWrite[1] === "reorder" && !channelWrite[2]) {
        if (!body || typeof body !== "object" || !Object.hasOwn(body, "channel_slugs")) return errorResponse("bad_request", "channel_slugs is required", 400);
        return json(await write((writer) => writer.reorderChannels((body as { channel_slugs: unknown }).channel_slugs)));
      }
      if (request.method === "PATCH" && channelWrite[1] && channelWrite[2] === "pin") {
        if (!body || typeof body !== "object" || !Object.hasOwn(body, "pinned")) return errorResponse("bad_request", "pinned is required", 400);
        return json(await write((writer) => writer.pinChannel(inviteToken(channelWrite[1]!), railsBoolean((body as { pinned: unknown }).pinned) ?? false)));
      }
      if (!body || typeof body !== "object" || !(body as { channel?: unknown }).channel || typeof (body as { channel?: unknown }).channel !== "object")
        return errorResponse("bad_request", "param is missing or the value is empty: channel", 400);
      const input = { ...(body as { channel: Record<string, unknown> }).channel };
      if (Object.hasOwn(input, "pinned")) input.pinned = railsBoolean(input.pinned) ?? false;
      if (request.method === "POST" && !channelWrite[1]) return json(await write((writer) => writer.createChannel(input)), 201);
      if (request.method === "PATCH" && channelWrite[1] && !channelWrite[2]) return json(await write((writer) => writer.updateChannel(inviteToken(channelWrite[1]!), input)));
      return errorResponse("not_found", "Not Found", 404);
    } catch (error) { const mapped = migratedReadError(error); if (mapped) return mapped; throw error; }
  }

  const focusLogs = pathname.match(/^\/api\/v1\/channels\/([^/]+)\/focus_logs$/);
  if (request.method === "GET" && focusLogs) {
    try {
      const session = await authenticate(request, env);
      const read = (reader: ProjectReader) => reader.listChannelFocusLogs(inviteToken(focusLogs[1]!));
      return json(readerFactory ? await read(await readerFactory(env, session)) : await withProjectReader(env, session, read), 200, PRIVATE_CONTENT);
    } catch (error) { const mapped = migratedReadError(error); if (mapped) return mapped; throw error; }
  }

  const focusLog = pathname.match(/^\/api\/v1\/channels\/([^/]+)\/focus_logs\/(\d+)$/);
  if (request.method === "DELETE" && focusLog) {
    try {
      const session = await authenticate(request, env);
      const hide = (writer: ProjectReader) => writer.hideChannelFocusLog(inviteToken(focusLog[1]!), focusLog[2]!);
      if (readerFactory) await hide(await readerFactory(env, session));
      else await withProjectWriter(env, session, hide);
      return new Response(null, { status: 204 });
    } catch (error) { const mapped = migratedReadError(error); if (mapped) return mapped; throw error; }
  }

  const channelRead = pathname.match(/^\/api\/v1\/channels(?:\/([^/]+)(?:\/(memos))?)?$/);
  if (request.method === "GET" && channelRead) {
    try {
      const session = await authenticate(request, env);
      const url = new URL(request.url);
      const run = async (callback: (reader: ProjectReader) => Promise<unknown>) => readerFactory
        ? callback(await readerFactory(env, session))
        : withProjectReader(env, session, callback);
      if (!channelRead[1]) return json(await run((reader) => reader.listChannels(railsBoolean(url.searchParams.get("pinned")) ?? false)));
      const slug = inviteToken(channelRead[1]);
      if (channelRead[2] === "memos") return json(await run((reader) => reader.listChannelMemos(slug, {
        page: integer(url.searchParams.get("page"), 2147483647, 1)!,
        perPage: integer(url.searchParams.get("per_page"), 100, 20)!,
      })));
      return json(await run((reader) => reader.getChannel(slug)));
    } catch (error) {
      const mapped = migratedReadError(error);
      if (mapped) return mapped;
      throw error;
    }
  }

  const documentProtection = pathname.match(/^\/api\/v1\/documents\/(\d+)\/protection$/);
  const memoProtection = pathname.match(/^\/api\/v1\/memos\/(\d+)\/protection$/);
  const protectionId = documentProtection?.[1] ?? memoProtection?.[1];
  const protectionList = request.method === "GET" && pathname === "/api/v1/content-protection";
  if (protectionList || (request.method === "POST" && protectionId)) {
    try {
      const session = await authenticate(request, env);
      if (protectionList) {
        const list = (reader: ProjectReader) => reader.protectedContent();
        return json(await (readerFactory ? list(await readerFactory(env, session)) : withProjectReader(env, session, list)), 200, PRIVATE_CONTENT);
      }
      requireProtectionAccess({ session });
      const input = await readJsonBody(request, 4096);
      if (input instanceof Response) return input;
      if (!input || typeof input !== "object") return errorResponse("bad_request", "保護状態を指定してください。", 400);
      const change = (writer: ProjectReader) => writer.protect(documentProtection ? "document" : "memo", protectionId!, input);
      return json(await (readerFactory ? change(await readerFactory(env, session)) : withProjectWriter(env, session, change)), 200, PRIVATE_CONTENT);
    } catch (error) {
      const mapped = migratedReadError(error);
      if (mapped) return mapped;
      throw error;
    }
  }

  const memoRead = pathname.match(/^\/api\/v1\/memos(?:\/(\d+))?$/);
  const memoSearch = request.method === "POST" && pathname === "/api/v1/memos/search";
  if ((request.method === "GET" && memoRead) || memoSearch) {
    try {
      const session = await authenticate(request, env);
      const url = new URL(request.url);
      const run = async (callback: (reader: ProjectReader) => Promise<unknown>) => readerFactory
        ? callback(await readerFactory(env, session))
        : withProjectReader(env, session, callback);
      if (memoRead?.[1]) return contentDetail(await run((reader) => reader.getMemo(memoRead[1]!)));
      let rawCursor = url.searchParams.get("cursor");
      let q = textParam(url.searchParams.get("q"));
      if (memoSearch) {
        const body = await readJsonBody(request, 32_768);
        if (body instanceof Response) return body;
        if (url.search || !body || typeof body !== "object" || !("q" in body) ||
            typeof body.q !== "string" || !body.q.trim() || body.q.length > 4096 || body.q.includes("\0") ||
            ("cursor" in body && typeof body.cursor !== "string")) {
          return errorResponse("bad_request", "Invalid search", 400);
        }
        q = body.q.trim();
        rawCursor = "cursor" in body && typeof body.cursor === "string" ? body.cursor : null;
      }
      const cursor = rawCursor && rawCursor.length <= 256 ? decodeCursor(rawCursor) : undefined;
      if (rawCursor !== null && (!cursor || BigInt(cursor.id) > 9223372036854775807n)) {
        return errorResponse("bad_request", "Invalid cursor", 400);
      }
      return json(await run((reader) => reader.listMemos({
        ...(cursor && { cursor }),
        ...((memoSearch || url.searchParams.get("scope") === "quick") && { quick: true }),
        q, limit: memoSearch ? 50 : integer(url.searchParams.get("limit"), 50, url.searchParams.has("limit") ? 50 : undefined),
      })), 200, PRIVATE_CONTENT);
    } catch (error) {
      const mapped = migratedReadError(error);
      if (mapped) return mapped;
      throw error;
    }
  }

  const memoShares = pathname.match(/^\/api\/v1\/memos\/(\d+)\/shares(?:\/(\d+))?$/);
  if (memoShares && (request.method === "GET" || request.method === "POST" || request.method === "DELETE")) {
    try {
      const session = await authenticate(request, env);
      const run = async (callback: (reader: ProjectReader) => Promise<unknown>) => readerFactory
        ? callback(await readerFactory(env, session))
        : request.method === "GET" ? withProjectReader(env, session, callback) : withProjectWriter(env, session, callback);
      if (request.method === "GET" && !memoShares[2]) return json(await run((reader) => reader.listMemoShares(memoShares[1]!)));
      if (request.method === "POST" && !memoShares[2]) return json(await run((reader) => reader.rejectMemoShareCreation(memoShares[1]!)), 201);
      if (request.method === "DELETE" && memoShares[2]) {
        await run((reader) => reader.deleteMemoShare(memoShares[1]!, memoShares[2]!));
        return new Response(null, { status: 204 });
      }
      return errorResponse("not_found", "Not Found", 404);
    } catch (error) { const mapped = migratedReadError(error); if (mapped) return mapped; throw error; }
  }

  const memoChannels = pathname.match(/^\/api\/v1\/memos\/(\d+)\/channels(?:\/(\d+))?$/);
  if (memoChannels && (request.method === "POST" || request.method === "DELETE")) {
    try {
      const session = await authenticate(request, env);
      const write = async (callback: (writer: ProjectReader) => Promise<unknown>) => readerFactory
        ? callback(await readerFactory(env, session)) : withProjectWriter(env, session, callback);
      if (request.method === "DELETE" && memoChannels[2]) {
        await write((writer) => writer.deleteMemoChannel(memoChannels[1]!, memoChannels[2]!));
        return new Response(null, { status: 204 });
      }
      if (request.method === "POST" && !memoChannels[2]) {
        let body: unknown;
        body = await readJsonBody(request, JSON_BODY_MAX_BYTES); if (body instanceof Response) return body;
        const ids = body && typeof body === "object" && Array.isArray((body as { channel_ids?: unknown }).channel_ids)
          ? (body as { channel_ids: unknown[] }).channel_ids.map(String).filter((id) => /^\d+$/.test(id)) : null;
        if (!ids) return errorResponse("bad_request", "channel_ids is required", 400);
        return json(await write((writer) => writer.addMemoChannels(memoChannels[1]!, ids)));
      }
      return errorResponse("not_found", "Not Found", 404);
    } catch (error) { const mapped = migratedReadError(error); if (mapped) return mapped; throw error; }
  }

  const memoComments = pathname.match(/^\/api\/v1\/memos\/(\d+)\/comments$/);
  if (memoComments && (request.method === "GET" || request.method === "POST")) {
    try {
      const session = await authenticate(request, env);
      const run = async (callback: (reader: ProjectReader) => Promise<unknown>) => readerFactory
        ? callback(await readerFactory(env, session))
        : request.method === "GET" ? withProjectReader(env, session, callback) : withProjectWriter(env, session, callback);
      if (request.method === "GET") return json(await run((reader) => reader.listMemoComments(memoComments[1]!)));
      let body: unknown;
      body = await readJsonBody(request, JSON_BODY_MAX_BYTES); if (body instanceof Response) return body;
      if (!body || typeof body !== "object" || !(body as { comment?: unknown }).comment || typeof (body as { comment?: unknown }).comment !== "object") {
        return errorResponse("bad_request", "comment is required", 400);
      }
      return json(await run((writer) => writer.createMemoComment(memoComments[1]!, (body as { comment: { body?: unknown } }).comment.body)), 201);
    } catch (error) { const mapped = migratedReadError(error); if (mapped) return mapped; throw error; }
  }

  const memoDelegate = pathname.match(/^\/api\/v1\/memos\/(\d+)\/delegate$/);
  if (request.method === "POST" && memoDelegate) {
    try {
      const session = await authenticate(request, env);
      const write = async (callback: (writer: ProjectReader) => Promise<unknown>) => readerFactory
        ? callback(await readerFactory(env, session)) : withProjectWriter(env, session, callback);
      return json(await write((writer) => writer.delegateMemo(memoDelegate[1]!)), 201);
    } catch (error) { const mapped = migratedReadError(error); if (mapped) return mapped; throw error; }
  }

  const memoWrite = pathname.match(/^\/api\/v1\/memos(?:\/(\d+))?$/);
  if (memoWrite && (request.method === "POST" || request.method === "PATCH" || request.method === "DELETE")) {
    try {
      const session = await authenticate(request, env);
      const write = async (callback: (writer: ProjectReader) => Promise<unknown>) => readerFactory
        ? callback(await readerFactory(env, session)) : withProjectWriter(env, session, callback);
      if (request.method === "DELETE" && memoWrite[1]) {
        await write((writer) => writer.deleteMemo(memoWrite[1]!));
        return new Response(null, { status: 204 });
      }
      let body: unknown;
      body = await readJsonBody(request, JSON_BODY_MAX_BYTES); if (body instanceof Response) return body;
      if (!body || typeof body !== "object" || !(body as { memo?: unknown }).memo || typeof (body as { memo?: unknown }).memo !== "object")
        return errorResponse("bad_request", "param is missing or the value is empty: memo", 400);
      const input = (body as { memo: object }).memo;
      if (request.method === "POST" && !memoWrite[1]) {
        const idempotencyKey = request.headers.get("Idempotency-Key");
        if (idempotencyKey && idempotencyKey.length > IDEMPOTENCY_KEY_MAX_LENGTH) {
          return errorResponse("bad_request", "Idempotency-Key is too long", 400);
        }
        if (idempotencyKey) {
          return (await write((writer) => writer.createMemoIdempotent(
            idempotencyKey,
            { method: "POST", path: pathname, fingerprint: requestFingerprint(input) },
            input,
          ))) as Response;
        }
        return json(await write((writer) => writer.createMemo(input)), 201);
      }
      if (request.method === "PATCH" && memoWrite[1]) return json(await write((writer) => writer.updateMemo(memoWrite[1]!, input)), 200, PRIVATE_CONTENT);
      return errorResponse("not_found", "Not Found", 404);
    } catch (error) { const mapped = migratedReadError(error); if (mapped) return mapped; throw error; }
  }

  if (request.method === "PATCH" && pathname === "/api/v1/notifications/mark_all_read") {
    try {
      const session = await authenticate(request, env);
      const write = async (callback: (writer: ProjectReader) => Promise<unknown>) => readerFactory
        ? callback(await readerFactory(env, session))
        : withProjectWriter(env, session, callback);
      await write((writer) => writer.markAllNotificationsRead());
      return new Response(null, { status: 204 });
    } catch (error) {
      const mapped = migratedReadError(error);
      if (mapped) return mapped;
      throw error;
    }
  }

  const notification = pathname.match(/^\/api\/v1\/notifications\/(\d+)$/);
  if (notification && (request.method === "PATCH" || request.method === "DELETE")) {
    try {
      const session = await authenticate(request, env);
      const write = async (callback: (writer: ProjectReader) => Promise<unknown>) => readerFactory
        ? callback(await readerFactory(env, session))
        : withProjectWriter(env, session, callback);
      if (request.method === "DELETE") {
        await write((writer) => writer.deleteNotification(notification[1]!));
        return new Response(null, { status: 204 });
      }
      let body: unknown;
      body = await readJsonBody(request, JSON_BODY_MAX_BYTES); if (body instanceof Response) return body;
      const rawValue = body && typeof body === "object" && "notification" in body
        && (body as { notification?: unknown }).notification && typeof (body as { notification?: unknown }).notification === "object"
        ? ((body as { notification: { is_read?: unknown } }).notification.is_read) : undefined;
      const value = railsBoolean(rawValue);
      if (value === undefined) return errorResponse("bad_request", "param is missing or the value is empty: notification.is_read", 400);
      return json(await write((writer) => writer.updateNotificationReadState(notification[1]!, value)));
    } catch (error) {
      const mapped = migratedReadError(error);
      if (mapped) return mapped;
      throw error;
    }
  }

  const managedInvite = pathname.match(/^\/api\/v1\/projects\/(\d+)\/invite$/);
  if (managedInvite && ["GET", "POST", "DELETE"].includes(request.method)) {
    try {
      const session = await authenticate(request, env);
      const write = async (callback: (writer: ProjectReader) => Promise<unknown>) => readerFactory
        ? callback(await readerFactory(env, session)) : withProjectWriter(env, session, callback);
      if (request.method === "GET") {
        const run = async (callback: (reader: ProjectReader) => Promise<unknown>) => readerFactory
          ? callback(await readerFactory(env, session)) : withProjectReader(env, session, callback);
        return json(await run((reader) => reader.getProjectInvite(managedInvite[1]!)));
      }
      if (request.method === "POST") return json(await write((writer) => writer.createProjectInvite(managedInvite[1]!)), 201);
      await write((writer) => writer.deleteProjectInvite(managedInvite[1]!));
      return new Response(null, { status: 204 });
    } catch (error) {
      const mapped = migratedReadError(error);
      if (mapped) return mapped;
      throw error;
    }
  }

  const publicInvite = pathname.match(/^\/api\/v1\/project-invites\/([^/]+)$/);
  if (request.method === "GET" && publicInvite) {
    try {
      const token = inviteToken(publicInvite[1]!);
      const run = async (callback: (reader: ProjectReader) => Promise<unknown>) => readerFactory
        ? callback(await readerFactory(env, ANONYMOUS_SESSION)) : withAnonymousProjectReader(env, callback);
      return json(await run((reader) => reader.getProjectInvitePreview(token)));
    } catch (error) {
      const mapped = migratedReadError(error);
      if (mapped) return mapped;
      throw error;
    }
  }

  const joinInvite = pathname.match(/^\/api\/v1\/project-invites\/([^/]+)\/join$/);
  if (request.method === "POST" && joinInvite) {
    try {
      const session = await authenticate(request, env);
      const token = inviteToken(joinInvite[1]!);
      const write = async (callback: (writer: ProjectReader) => Promise<unknown>) => readerFactory
        ? callback(await readerFactory(env, session)) : withProjectWriter(env, session, callback);
      return json(await write((writer) => writer.joinProjectInvite(token)));
    } catch (error) {
      const mapped = migratedReadError(error);
      if (mapped) return mapped;
      throw error;
    }
  }

  if (request.method === "GET" && pathname === "/api/v1/projects/timeline") {
    try {
      const session = await authenticate(request, env);
      const result = readerFactory
        ? await (await readerFactory(env, session)).timeline()
        : await withProjectReader(env, session, reader => reader.timeline());
      return json(result);
    } catch (error) {
      const mapped = migratedReadError(error);
      if (mapped) return mapped;
      throw error;
    }
  }

  if (((request.method === "GET" && !/^\/api\/v1\/projects\/\d+\/status_options$/.test(pathname)) || (request.method === "POST" && pathname === "/api/v1/projects")
    || ((request.method === "PATCH" || request.method === "DELETE") && /^\/api\/v1\/projects\/\d+$/.test(pathname))) && pathname.startsWith("/api/v1/projects")) {
    const match = pathname.match(/^\/api\/v1\/projects(?:\/(\d+)(\/(?:tasks|inbox))?)?$/);
    if (!match) return errorResponse("not_found", "Not Found", 404);
    try {
      const session = await authenticate(request, env);
      const url = new URL(request.url);
      const run = async (callback: (reader: ProjectReader) => Promise<unknown>) => readerFactory
        ? callback(await readerFactory(env, session))
        : withProjectReader(env, session, callback);

      if (request.method === "DELETE") {
        const write = async (callback: (writer: ProjectReader) => Promise<unknown>) => readerFactory
          ? callback(await readerFactory(env, session)) : withProjectWriter(env, session, callback);
        await write((writer) => writer.deleteProject(match[1]!));
        return new Response(null, { status: 204 });
      }

      if (request.method === "POST" || request.method === "PATCH") {
        let body: unknown;
        body = await readJsonBody(request, JSON_BODY_MAX_BYTES); if (body instanceof Response) return body;
        if (!body || typeof body !== "object" || !("project" in body) || !(body as { project?: unknown }).project || typeof (body as { project?: unknown }).project !== "object") {
          return errorResponse("bad_request", "param is missing or the value is empty: project", 400);
        }
        const project = (body as { project: Record<string, unknown> }).project;
        if (request.method === "POST" && !("name" in project)) return errorResponse("bad_request", "param is missing or the value is empty: name", 400);
        const write = async (callback: (writer: ProjectReader) => Promise<unknown>) => readerFactory
          ? callback(await readerFactory(env, session)) : withProjectWriter(env, session, callback);
        if (request.method === "POST") return json(await write((writer) => writer.createProject(project)), 201);
        return json(await write((writer) => writer.updateProject(match[1]!, project)));
      }

      if (!match[1]) {
        return json(await run((reader) => reader.list({ q: textParam(url.searchParams.get("q")), limit: integer(url.searchParams.get("limit"), 50) })));
      }
      if (!match[2]) return json(await run((reader) => reader.show(match[1]!)));
      if (match[2] === "/inbox") return json(await run((reader) => reader.inbox(match[1]!)));

      const cursorValue = url.searchParams.get("cursor") || undefined;
      const cursor = cursorValue ? decodeCursor(cursorValue) : undefined;
      if (cursorValue && !cursor) return errorResponse("bad_request", "Invalid cursor", 400);
      const scope = url.searchParams.get("scope");
      if (scope === "next" && cursor) return errorResponse("bad_request", "Invalid cursor", 400);
      return json(await run((reader) => reader.tasks(match[1]!, {
        ...((scope === "next" || scope === "active" || scope === "references") && { scope }),
        status: textParam(url.searchParams.get("status")),
        statusOptionId: textParam(url.searchParams.get("status_option_id")),
        delegationType: textParam(url.searchParams.get("delegation_type")),
        limit: integer(url.searchParams.get("limit"), 100, 50)!, cursor,
        story: url.searchParams.get("view") === "story",
      })));
    } catch (error) {
      const mapped = migratedReadError(error);
      if (mapped) return mapped;
      throw error;
    }
  }

  if (request.method === "PATCH" && /^\/api\/v1\/projects\/\d+\/board_order$/.test(pathname)) {
    const match = pathname.match(/^\/api\/v1\/projects\/(\d+)\/board_order$/)!;
    try {
      const session = await authenticate(request, env);
      let body: unknown;
      body = await readJsonBody(request, JSON_BODY_MAX_BYTES); if (body instanceof Response) return body;
      const input = body && typeof body === "object" ? body as Record<string, unknown> : {};
      const write = async (callback: (writer: ProjectReader) => Promise<unknown>) => readerFactory
        ? callback(await readerFactory(env, session)) : withProjectWriter(env, session, callback);
      return json(await write((writer) => writer.updateProjectBoardOrder(match[1]!, input)));
    } catch (error) {
      const mapped = migratedReadError(error);
      if (mapped) return mapped;
      throw error;
    }
  }

  const statusOptionRoute = pathname.match(/^\/api\/v1\/projects\/(\d+)\/status_options(?:\/(reorder|\d+))?$/);
  if (statusOptionRoute && ["GET", "POST", "PATCH", "DELETE"].includes(request.method)) {
    const [, projectId, target] = statusOptionRoute;
    try {
      const session = await authenticate(request, env);
      const write = async (callback: (writer: ProjectReader) => Promise<unknown>) => readerFactory
        ? callback(await readerFactory(env, session)) : withProjectWriter(env, session, callback);
      if (request.method === "GET" && !target) {
        const read = async (callback: (reader: ProjectReader) => Promise<unknown>) => readerFactory
          ? callback(await readerFactory(env, session)) : withProjectReader(env, session, callback);
        return json(await read((reader) => reader.listProjectStatusOptions(projectId!)));
      }
      if (request.method === "DELETE" && target && target !== "reorder") {
        await write((writer) => writer.deleteProjectStatusOption(projectId!, target));
        return new Response(null, { status: 204 });
      }
      let body: unknown;
      body = await readJsonBody(request, JSON_BODY_MAX_BYTES); if (body instanceof Response) return body;
      if (request.method === "PATCH" && target === "reorder") {
        if (!body || typeof body !== "object" || !("status_option_ids" in body)
          || !Array.isArray((body as { status_option_ids?: unknown }).status_option_ids)
          || (body as { status_option_ids: unknown[] }).status_option_ids.length === 0) {
          return errorResponse("bad_request", "param is missing or the value is empty: status_option_ids", 400);
        }
        return json(await write((writer) => writer.reorderProjectStatusOptions(projectId!, (body as { status_option_ids: unknown }).status_option_ids)));
      }
      if (!body || typeof body !== "object" || !("status_option" in body)
        || !(body as { status_option?: unknown }).status_option || typeof (body as { status_option?: unknown }).status_option !== "object") {
        return errorResponse("bad_request", "param is missing or the value is empty: status_option", 400);
      }
      const input = (body as { status_option: Record<string, unknown> }).status_option;
      if (request.method === "POST" && !target) return json(await write((writer) => writer.createProjectStatusOption(projectId!, input)), 201);
      if (request.method === "PATCH" && target && target !== "reorder") {
        return json(await write((writer) => writer.updateProjectStatusOption(projectId!, target, input)));
      }
      return errorResponse("not_found", "Not Found", 404);
    } catch (error) {
      const mapped = migratedReadError(error);
      if (mapped) return mapped;
      throw error;
    }
  }

  // 取り込みの残り容量（本文の使用量と上限、画像の上限）。
  if (request.method === "GET" && pathname === "/api/v1/documents/import/quota") {
    try {
      const session = await authenticate(request, env);
      const run = async (callback: (reader: ProjectReader) => Promise<unknown>) => readerFactory
        ? callback(await readerFactory(env, session)) : withProjectReader(env, session, callback);
      return json(await run((reader) => reader.getImportQuota()));
    } catch (error) {
      const mapped = migratedReadError(error); if (mapped) return mapped; throw error;
    }
  }

  // Obsidian の .md 取り込み（1リクエスト50件まで、本文はサーバでも再検証）。
  if (request.method === "POST" && pathname === "/api/v1/documents/import") {
    try {
      const session = await authenticate(request, env);
      const limited = await limitRequest(env.RATE_LIMIT_IMPORT, `import:${session.subject}`, "import");
      if (limited) return limited;
      const body = await readJsonBody(request, DOCUMENT_IMPORT_BODY_MAX_BYTES); if (body instanceof Response) return body;
      const write = async (callback: (writer: ProjectReader) => Promise<unknown>) => readerFactory
        ? callback(await readerFactory(env, session)) : withProjectWriter(env, session, callback);
      return json(await write((writer) => writer.importDocuments(body)));
    } catch (error) {
      const mapped = migratedReadError(error); if (mapped) return mapped; throw error;
    }
  }

  const revisionList = pathname.match(/^\/api\/v1\/documents\/(\d+)\/revisions$/);
  const revisionDetail = pathname.match(/^\/api\/v1\/documents\/(\d+)\/revisions\/(\d+)$/);
  const revisionRestore = pathname.match(/^\/api\/v1\/documents\/(\d+)\/revisions\/(\d+)\/restore$/);
  const revision = revisionList ?? revisionDetail ?? revisionRestore;
  if (revision) {
    const privateError = (response: Response) => {
      response.headers.set("cache-control", "private, no-store");
      return response;
    };
    try {
      const session = await authenticate(request, env);
      if (request.method !== (revisionRestore ? "POST" : "GET")) return privateError(errorResponse("not_found", "Not Found", 404));
      if (revisionRestore) {
        const body = await readJsonBody(request, 1024);
        if (body instanceof Response) return privateError(body);
        const expected = (body as { expected_updated_at?: unknown } | null)?.expected_updated_at;
        const write = (writer: ProjectReader) => writer.restoreDocumentRevision(revisionRestore[1]!, revisionRestore[2]!, expected);
        const data = readerFactory ? await write(await readerFactory(env, session)) : await withProjectWriter(env, session, write);
        return json(data, 200, PRIVATE_CONTENT);
      }
      const read = (reader: ProjectReader) => reader.getDocumentRevisions(revision[1]!, revision[2]);
      const data = readerFactory ? await read(await readerFactory(env, session)) : await withProjectReader(env, session, read);
      return json(data, 200, PRIVATE_CONTENT);
    } catch (error) {
      const mapped = migratedReadError(error);
      if (mapped) return privateError(mapped);
      throw error;
    }
  }

  const handlesDocumentRoute = request.method === "GET"
    || (request.method === "POST" && pathname === "/api/v1/documents")
    || (request.method === "POST" && /^\/api\/v1\/documents\/\d+\/publish$/.test(pathname))
    || ((request.method === "PATCH" || request.method === "DELETE") && /^\/api\/v1\/documents\/\d+$/.test(pathname));
  if (handlesDocumentRoute && pathname.startsWith("/api/v1/documents")) {
    const isLinkIndex = request.method === "GET" && pathname === "/api/v1/documents/link_index";
    const match = pathname.match(/^\/api\/v1\/documents(?:\/(\d+)(\/(?:publish|markdown))?)?$/);
    if (!match && !isLinkIndex) return errorResponse("not_found", "Not Found", 404);
    try {
      const session = await authenticate(request, env);
      const url = new URL(request.url);
      const run = async (callback: (reader: ProjectReader) => Promise<unknown>) => readerFactory
        ? callback(await readerFactory(env, session))
        : withProjectReader(env, session, callback);

      // wiki リンク解決用の本人 Document の索引（本文なし）。
      if (isLinkIndex || !match) {
        return json(await run((reader) => reader.getDocumentLinkIndex()));
      }

      if (request.method === "GET" && !match[1] && url.searchParams.has("capabilities")) {
        if (url.searchParams.get("capabilities") !== "sheet" || [...url.searchParams.keys()].length !== 1) return errorResponse("bad_request","Invalid sheet capability query",400);
        if (env.DOCUMENT_SHEETS_ENABLED !== "true") return json({sheet_capabilities:{enabled:false}},200,{"cache-control":"private, no-store"});
        return json(await run(reader=>reader.getDocumentSheetCapabilities()),200,{"cache-control":"private, no-store"});
      }
      if (request.method === "POST") {
        if (match[1] && match[2] === "/publish") {
          const write = async (callback: (writer: ProjectReader) => Promise<unknown>) => readerFactory
            ? callback(await readerFactory(env, session)) : withProjectWriter(env, session, callback);
          return json(await write((writer) => writer.publishDocument(match[1]!)));
        }
        let body: unknown;
        body = await readJsonBody(request, JSON_BODY_MAX_BYTES); if (body instanceof Response) return body;
        if (!body || typeof body !== "object" || !("document" in body) || !(body as { document?: unknown }).document || typeof (body as { document?: unknown }).document !== "object") {
          return errorResponse("bad_request", "param is missing or the value is empty: document", 400);
        }
        const write = async (callback: (writer: ProjectReader) => Promise<unknown>) => readerFactory
          ? callback(await readerFactory(env, session)) : withProjectWriter(env, session, callback);
        const input=(body as {document:Record<string,unknown>}).document;
        if (input.content_format === 'sheet' || Object.hasOwn(input,'sheet')) {
          if (env.DOCUMENT_SHEETS_ENABLED !== 'true') throw new SheetUnavailableError();
          return await write(writer=>writer.createDocumentSheet(input,request.headers.get('Idempotency-Key') ?? '')) as Response;
        }
        return json(await write((writer) => writer.createDocument((body as { document: object }).document)), 201);
      }

      if (request.method === "PATCH" && match[1]) {
        let body: unknown;
        body = await readJsonBody(request, JSON_BODY_MAX_BYTES); if (body instanceof Response) return body;
        if (!body || typeof body !== "object" || !("document" in body) || !(body as { document?: unknown }).document || typeof (body as { document?: unknown }).document !== "object") {
          return errorResponse("bad_request", "param is missing or the value is empty: document", 400);
        }
        const write = async (callback: (writer: ProjectReader) => Promise<unknown>) => readerFactory
          ? callback(await readerFactory(env, session)) : withProjectWriter(env, session, callback);
        const input=(body as {document:Record<string,unknown>}).document;
        if (Object.hasOwn(input,'sheet')) {
          if (env.DOCUMENT_SHEETS_ENABLED !== 'true') throw new SheetUnavailableError();
          return json(await write(writer=>writer.updateDocumentSheet(match[1]!,input)),200,{"cache-control":"private, no-store"});
        }
        return json(await write((writer) => writer.updateDocument(match[1]!, (body as { document: object }).document)), 200, PRIVATE_CONTENT);
      }

      if (request.method === "DELETE" && match[1]) {
        const write = async (callback: (writer: ProjectReader) => Promise<unknown>) => readerFactory
          ? callback(await readerFactory(env, session)) : withProjectWriter(env, session, callback);
        await write((writer) => writer.deleteDocument(match[1]!));
        return new Response(null, { status: 204 });
      }

      if (match[1] && match[2] === "/markdown") {
        return contentDetail(await run((reader) => reader.getDocumentMarkdown(match[1]!)));
      }

      if (match[1]) {
        if (url.searchParams.has('include')) {
          if (url.searchParams.get('include') !== 'sheet' || [...url.searchParams.keys()].length !== 1) return errorResponse('bad_request','Invalid sheet detail query',400);
          if (env.DOCUMENT_SHEETS_ENABLED !== 'true') throw new SheetUnavailableError();
          return json(await run(reader=>reader.getDocumentSheet(match[1]!)),200,{"cache-control":"private, no-store"});
        }
        return contentDetail(await run((reader) => reader.getDocument(match[1]!)));
      }

      const projectId = textParam(url.searchParams.get("project_id"));
      const limitParam = url.searchParams.get("limit");
      const cursorValue = url.searchParams.get("cursor") || undefined;
      const paginate = Boolean(projectId || present(limitParam) || cursorValue);
      const cursor = cursorValue ? decodeCursor(cursorValue) : undefined;
      if (cursorValue && !cursor) return errorResponse("bad_request", "Invalid cursor", 400);
      if (projectId && (!/^\d+$/.test(projectId) || BigInt(projectId) <= 0n)) {
        return errorResponse("not_found", `Couldn't find Project with 'id'=${projectId}`, 404);
      }

      return json(await run((reader) => reader.listDocuments({
        q: textParam(url.searchParams.get("q")),
        type: textParam(url.searchParams.get("type")),
        documentKind: textParam(url.searchParams.get("document_kind")),
        projectId,
        closed: textParam(url.searchParams.get("closed")),
        shipOn: textParam(url.searchParams.get("ship_on")),
        limit: integer(limitParam, 100, paginate ? 50 : undefined),
        cursor,
        paginate,
      })));
    } catch (error) {
      const mapped = migratedReadError(error);
      if (mapped) return mapped;
      throw error;
    }
  }

  const handlesTaskRoute = request.method === "GET"
    || (request.method === "POST" && pathname === "/api/v1/tasks")
    || (request.method === "PATCH" && /^\/api\/v1\/tasks\/\d+$/.test(pathname))
    || (request.method === "DELETE" && /^\/api\/v1\/tasks\/\d+$/.test(pathname))
    || (request.method === "PATCH" && pathname.endsWith("/transition"))
    || (request.method === "POST" && (pathname.endsWith("/approve") || pathname.endsWith("/partial_approve") || pathname.endsWith("/revise") || pathname.endsWith("/create_document") || pathname.endsWith("/link_document")))
    || (request.method === "DELETE" && pathname.endsWith("/unlink_document"));
  if (handlesTaskRoute && pathname.startsWith("/api/v1/tasks")) {
    const match = pathname.match(/^\/api\/v1\/tasks(?:\/(\d+)(\/(?:transition|approve|partial_approve|revise|create_document|link_document|unlink_document))?)?$/);
    if (!match) return errorResponse("not_found", "Not Found", 404);
    try {
      const session = await authenticate(request, env);
      const url = new URL(request.url);
      const run = async (callback: (reader: ProjectReader) => Promise<unknown>) => readerFactory
        ? callback(await readerFactory(env, session))
        : withProjectReader(env, session, callback);
      if (request.method === "POST" && pathname === "/api/v1/tasks") {
        let body: unknown;
        body = await readJsonBody(request, JSON_BODY_MAX_BYTES); if (body instanceof Response) return body;
        if (!body || typeof body !== "object" || !("task" in body) || !(body as { task?: unknown }).task || typeof (body as { task?: unknown }).task !== "object") {
          return errorResponse("bad_request", "param is missing or the value is empty: task", 400);
        }
        const write = async (callback: (writer: ProjectReader) => Promise<unknown>) => readerFactory
          ? callback(await readerFactory(env, session)) : withProjectWriter(env, session, callback);
        const idempotencyKey = request.headers.get("Idempotency-Key");
        if (idempotencyKey && idempotencyKey.length > IDEMPOTENCY_KEY_MAX_LENGTH) {
          return errorResponse("bad_request", "Idempotency-Key is too long", 400);
        }
        if (idempotencyKey) {
          return (await write((writer) => writer.createTaskIdempotent(
            idempotencyKey,
            { method: "POST", path: pathname, fingerprint: requestFingerprint((body as { task: object }).task) },
            (body as { task: object }).task,
          ))) as Response;
        }
        return json(await write((writer) => writer.createTask((body as { task: object }).task)), 201);
      }
      if (request.method === "PATCH" && match[1] && !match[2]) {
        let body: unknown;
        body = await readJsonBody(request, JSON_BODY_MAX_BYTES); if (body instanceof Response) return body;
        if (!body || typeof body !== "object" || !("task" in body) || !(body as { task?: unknown }).task || typeof (body as { task?: unknown }).task !== "object") {
          return errorResponse("bad_request", "param is missing or the value is empty: task", 400);
        }
        const write = async (callback: (writer: ProjectReader) => Promise<unknown>) => readerFactory
          ? callback(await readerFactory(env, session)) : withProjectWriter(env, session, callback);
        return json(await write((writer) => writer.updateTask(match[1]!, (body as { task: object }).task)));
      }
      if (request.method === "DELETE" && match[1] && !match[2]) {
        const write = async (callback: (writer: ProjectReader) => Promise<unknown>) => readerFactory
          ? callback(await readerFactory(env, session)) : withProjectWriter(env, session, callback);
        await write((writer) => writer.deleteTask(match[1]!));
        return new Response(null, { status: 204 });
      }
      if (request.method === "PATCH" && match[1] && match[2] === "/transition") {
        let body: unknown;
        body = await readJsonBody(request, JSON_BODY_MAX_BYTES); if (body instanceof Response) return body;
        if (!body || typeof body !== "object") return errorResponse("bad_request", "param is missing or the value is empty: status", 400);
        const raw = body as { status?: unknown; status_option_id?: unknown; scheduled_at?: unknown };
        if (raw.status == null || String(raw.status).trim() === "") {
          return errorResponse("bad_request", "param is missing or the value is empty: status", 400);
        }
        const scheduledAt = raw.scheduled_at;
        if (scheduledAt !== undefined && scheduledAt !== null && (
          typeof scheduledAt !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(scheduledAt) ||
          scheduledAt.startsWith("0000") || !Number.isFinite(Date.parse(scheduledAt)) || new Date(scheduledAt).toISOString() !== scheduledAt
        )) {
          return errorResponse("bad_request", "期限に有効なUTC日時を指定してください", 400);
        }
        const statusOptionId = raw.status_option_id == null || String(raw.status_option_id).trim() === ""
          ? undefined : String(raw.status_option_id);
        const write = async (callback: (writer: ProjectReader) => Promise<unknown>) => readerFactory
          ? callback(await readerFactory(env, session))
          : withProjectWriter(env, session, callback);
        return json(await write((writer) => writer.transitionTask(match[1]!, {
          status: String(raw.status), statusOptionId,
          ...(scheduledAt !== undefined ? { scheduledAt } : {}),
        })));
      }
      if (request.method === "POST" && match[1] && match[2] === "/approve") {
        const write = async (callback: (writer: ProjectReader) => Promise<unknown>) => readerFactory
          ? callback(await readerFactory(env, session))
          : withProjectWriter(env, session, callback);
        return json(await write((writer) => writer.approveTask(match[1]!)));
      }
      if (request.method === "POST" && match[1] && match[2] === "/partial_approve") {
        let body: unknown;
        body = await readJsonBody(request, JSON_BODY_MAX_BYTES); if (body instanceof Response) return body;
        const raw = body && typeof body === "object" ? body as { sections?: unknown } : {};
        const write = async (callback: (writer: ProjectReader) => Promise<unknown>) => readerFactory
          ? callback(await readerFactory(env, session))
          : withProjectWriter(env, session, callback);
        return json(await write((writer) => writer.partialApproveTask(match[1]!, raw.sections)));
      }
      if (request.method === "POST" && match[1] && match[2] === "/revise") {
        let body: unknown;
        body = await readJsonBody(request, JSON_BODY_MAX_BYTES); if (body instanceof Response) return body;
        const raw = body && typeof body === "object" ? body as { revision_note?: unknown } : {};
        const write = async (callback: (writer: ProjectReader) => Promise<unknown>) => readerFactory
          ? callback(await readerFactory(env, session))
          : withProjectWriter(env, session, callback);
        return json(await write((writer) => writer.reviseTask(match[1]!, raw.revision_note)));
      }
      if (request.method === "POST" && match[1] && match[2] === "/create_document") {
        let body: unknown; body = await readJsonBody(request, JSON_BODY_MAX_BYTES); if (body instanceof Response) return body;
        const input = body && typeof body === "object" ? (body as { document?: unknown }).document : null;
        const write = async (callback: (writer: ProjectReader) => Promise<unknown>) => readerFactory ? callback(await readerFactory(env, session)) : withProjectWriter(env, session, callback);
        return json(await write((writer) => writer.createTaskDocument(match[1]!, input && typeof input === "object" ? input as Record<string, unknown> : {})), 201);
      }
      if (request.method === "POST" && match[1] && match[2] === "/link_document") {
        let body: unknown; body = await readJsonBody(request, JSON_BODY_MAX_BYTES); if (body instanceof Response) return body;
        const documentId = body && typeof body === "object" ? String((body as { document_id?: unknown }).document_id ?? "") : "";
        if (!/^\d+$/.test(documentId)) return errorResponse("bad_request", "param is missing or the value is empty: document_id", 400);
        const write = async (callback: (writer: ProjectReader) => Promise<unknown>) => readerFactory ? callback(await readerFactory(env, session)) : withProjectWriter(env, session, callback);
        return json(await write((writer) => writer.linkTaskDocument(match[1]!, documentId)));
      }
      if (request.method === "DELETE" && match[1] && match[2] === "/unlink_document") {
        const documentId = url.searchParams.get("document_id") ?? "";
        if (!/^\d+$/.test(documentId)) return errorResponse("bad_request", "param is missing or the value is empty: document_id", 400);
        const write = async (callback: (writer: ProjectReader) => Promise<unknown>) => readerFactory ? callback(await readerFactory(env, session)) : withProjectWriter(env, session, callback);
        return json(await write((writer) => writer.unlinkTaskDocument(match[1]!, documentId)));
      }
      if (request.method !== "GET") return errorResponse("not_found", "Not Found", 404);
      if (match[2]) return errorResponse("not_found", "Not Found", 404);
      if (match[1] && !match[2]) return json(await run((reader) => reader.getTask(match[1]!)));
      return json(await run((reader) => reader.listTasks({
        today: url.searchParams.get("today") === "true",
        status: present(url.searchParams.get("status")) ? url.searchParams.get("status")! : undefined,
        incomplete: booleanParam(url.searchParams.get("incomplete")),
        projectId: present(url.searchParams.get("project_id")) ? url.searchParams.get("project_id")! : undefined,
        delegationType: present(url.searchParams.get("delegation_type")) ? url.searchParams.get("delegation_type")! : undefined,
        q: present(url.searchParams.get("q")) ? url.searchParams.get("q")! : undefined,
        preview: url.searchParams.get("preview"),
        previewPeriod: url.searchParams.get("preview_period") === "week" ? "week" : "today",
        previewSources: allParams(url, "preview_sources"),
        selectedTaskIds: allParams(url, "selected_task_ids"),
        limit: integer(url.searchParams.get("limit"), 50),
      })));
    } catch (error) {
      const mapped = migratedReadError(error);
      if (mapped) return mapped;
      throw error;
    }
  }

  if (request.method === "GET" && pathname === "/api/v1/me") {
    try {
      const session = await authenticate(request, env);
      const url = new URL(request.url);
      const run = async (callback: (reader: ProjectReader) => Promise<unknown>) => readerFactory
        ? callback(await readerFactory(env, session))
        : withProjectReader(env, session, callback);

      if (booleanParam(url.searchParams.get("lite"))) {
        return json(await run((reader) => reader.getMeLite()));
      }
      if (booleanParam(url.searchParams.get("profile"))) {
        return json(await run((reader) => reader.getMeProfile()));
      }
      return json(await run((reader) => reader.getMeFull(url.searchParams.get("range"))));
    } catch (error) {
      const mapped = migratedReadError(error);
      if (mapped) return mapped;
      throw error;
    }
  }


  if (request.method === "PATCH" && pathname === "/api/v1/me") {
    try {
      const session = await authenticate(request, env);
      let body: unknown; body = await readJsonBody(request, JSON_BODY_MAX_BYTES); if (body instanceof Response) return body;
      const run = async (callback: (writer: ProjectReader) => Promise<unknown>) => readerFactory
        ? callback(await readerFactory(env, session)) : withProjectWriter(env, session, callback);
      return json(await run((writer) => writer.updateMe(body && typeof body === "object" ? body as Record<string, unknown> : {})));
    } catch (error) {
      if (error instanceof MeValidationError) return json({ error: { code: "validation_failed", message: error.message, details: error.details } }, 422);
      const mapped = migratedReadError(error); if (mapped) return mapped; throw error;
    }
  }

  if (request.method === "POST" && pathname === "/api/v1/events") {
    try {
      let body: unknown;
      body = await readJsonBody(request, EVENTS_BODY_MAX_BYTES); if (body instanceof Response) return body;
      const events = parseEvents(body);
      if (!events) return errorResponse("bad_request", "events must be a non-empty array of at most 20 entries", 400);
      let subject: string | null = null;
      try { subject = (await authenticate(request, env)).subject; } catch { subject = null; }
      const anonymousId = parseAnonymousId(body);
      if (!subject && !anonymousId) return errorResponse("unauthorized", "Unauthorized", 401);
      const limited = await limitRequest(
        env.RATE_LIMIT_EVENTS,
        subject ? `events:sub:${subject}` : `events:anon:${anonymousId}`,
        "events",
      );
      if (limited) return limited;
      const accepted = await withEventWriter(env, subject, (client, userId) =>
        insertProductEvents(client, { userId, anonymousId, events }));
      return json({ accepted }, 202);
    } catch (error) {
      const mapped = migratedReadError(error); if (mapped) return mapped; throw error;
    }
  }

  if (request.method === "DELETE" && pathname === "/api/v1/account") {
    try {
      const session = await authenticate(request, env);
      let confirmation = new URL(request.url).searchParams.get("confirmation");
      const rawBodyOrResponse = await readTextBody(request, JSON_BODY_MAX_BYTES);
      if (rawBodyOrResponse instanceof Response) return rawBodyOrResponse;
      const rawBody = rawBodyOrResponse;
      if (rawBody.trim() !== "") {
        if (request.headers.get("content-type")?.includes("application/x-www-form-urlencoded")) {
          confirmation = new URLSearchParams(rawBody).get("confirmation");
        } else {
          let body: unknown;
          try { body = JSON.parse(rawBody); }
          catch { return errorResponse("bad_request", "Invalid JSON", 400); }
          const input = body && typeof body === "object" ? body as Record<string, unknown> : {};
          confirmation = typeof input.confirmation === "string" ? input.confirmation : null;
        }
      }
      if (confirmation !== "退会") {
        return errorResponse("confirmation_required", "退会するには「退会」と入力してください", 422);
      }
      await accountDelete(env, session.subject, session.claims.email);
      return new Response(null, { status: 204 });
    } catch (error) {
      const mapped = migratedReadError(error); if (mapped) return mapped; throw error;
    }
  }

  if (request.method === "POST" && pathname === "/api/v1/account/rejoin") {
    try {
      const session = await authenticate(request, env);
      await accountRejoin(env, session);
      return new Response(null, { status: 204 });
    } catch (error) {
      const mapped = migratedReadError(error); if (mapped) return mapped; throw error;
    }
  }

  return errorResponse("not_found", "Not Found", 404);
}

// Coarse abuse gates ahead of routing. IP is a high-limit insurance only —
// the real budgets are per subject (authenticated API) and per
// subject/anonymous_id (events, enforced inside its branch where the body is
// already parsed). Authentication here is only for deriving the subject; the
// route re-verifies the token itself.
async function rateLimitGate(request: Request, env: Env): Promise<Response | null> {
  const { pathname } = new URL(request.url);
  if (!pathname.startsWith("/api/v1/") || request.method === "OPTIONS") return null;
  if (pathname === "/api/v1/health") return null;

  const ip = request.headers.get("cf-connecting-ip");
  if (ip) {
    const ipLimited = await limitRequest(env.RATE_LIMIT_IP, `ip:${ip}`, "ip");
    if (ipLimited) return ipLimited;
  }

  if (pathname === "/api/v1/events" || !request.headers.has("authorization")) return null;
  let subject: string | null = null;
  try { subject = (await authenticate(request, env)).subject; } catch { return null; }
  const routeClass = apiRouteClass(request.method);
  return limitRequest(env.RATE_LIMIT_API, `api:${routeClass}:${subject}`, routeClass);
}

type WaitUntilContext = { waitUntil(promise: Promise<unknown>): void };

async function handleRequest(request: Request, env: Env, readerFactory?: ReaderFactory, accountDelete?: AccountDelete, accountRejoin?: AccountRejoin, ctx?: WaitUntilContext): Promise<Response> {
  const startedAt = performance.now();
  let response: Response;
  try {
    const limited = await rateLimitGate(request, env);
    const usage = !limited && /^\/(?:mcp$|api\/v1\/(?:app_ai$|bot\/))/.test(new URL(request.url).pathname)
      ? collectUsage(env,ctx) : undefined;
    response = limited
      ? withCors(limited, request, env, performance.now() - startedAt)
      : withCors(await route(request, usage?.env ?? env, readerFactory, accountDelete, accountRejoin ?? rejoinAccountWithWriter, ctx), request, env, performance.now() - startedAt);
    usage?.flush();
  } catch {
    response = withCors(errorResponse("internal_error", "Internal Server Error", 500), request, env, performance.now() - startedAt);
  }
  // Include gate errors and unsupported methods in the private sharing boundary.
  if (/^\/api\/v1\/(?:public\/shares(?:\/|$)|documents\/\d+\/review_(?:share|comments)(?:\/|$))/.test(new URL(request.url).pathname)) {
    response.headers.set("Cache-Control","private, no-store");
    response.headers.set("X-Robots-Tag","noindex");
  }
  // 401/403/429 と ID のたどりを数える（KV 未設定なら何もしない。応答には影響させない）。
  recordSecurityObservation(request, response.status, env, ctx);
  return response;
}

export async function fetch(request: Request, env: Env, ctx?: WaitUntilContext): Promise<Response> {
  return handleRequest(request, env, undefined, undefined, undefined, ctx);
}

export function createWorker(readerFactory?: ReaderFactory, accountDelete?: AccountDelete, accountRejoin?: AccountRejoin) {
  return {
    async fetch(request: Request, env: Env, ctx?: WaitUntilContext): Promise<Response> {
      return handleRequest(request, env, readerFactory, accountDelete, accountRejoin, ctx);
    },
    queue: consumeContextBatch,
    scheduled(controller: { scheduledTime: number; cron: string }, env: Env, ctx: { waitUntil(promise: Promise<unknown>): void }): void {
      if (controller.cron === "*/2 * * * *") {
        scheduleContextIndex(env,ctx);
        scheduleDraftChecks(env,ctx);
        return;
      }
      if (controller.cron === OVERNIGHT_CRON) {
        scheduleOvernightWake(controller.scheduledTime, env, ctx);
        return;
      }
      scheduleJournalReminders(controller, env, ctx);
      scheduleEventReminders(controller, env, ctx);
      scheduleNotionSync(controller, env, ctx);
      scheduleProductEventsRetention(controller, env, ctx);
      scheduleBotRequestRetention(controller, env, ctx);
      scheduleWithdrawalStorageCleanup(controller, env, ctx);
      scheduleSecurityAlerts(controller, env, ctx);
    },
  };
}

export default createWorker();
