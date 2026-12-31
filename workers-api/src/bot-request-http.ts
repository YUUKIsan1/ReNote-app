import { ZodError, z } from "zod";
import { AuthenticationError, AuthenticationServiceUnavailableError, authenticate } from "./auth.ts";
import { contextPackSchema, queryBrowserContextPack } from "./bot-context-pack.ts";
import { contextPacksEnabled } from "./bot-controls.ts";
import { botManagementReady } from "./bot-management.ts";
import {
  BotRequestError,
  botRequestConversationsEnabled, conversationStorageReady, readBrowserBotConversation,
  botRequestOvernightEnabled, readBrowserOvernightQueue,
  bindAssigneeRoute,
  botRequestAssigneesEnabled, botRequestMuseEnabled,
  cancelBrowserBotRequest,
  createBrowserBotRequest,
  listBrowserBotRequests,
  listBrowserBotAssignees,
  previewBrowserBotRequest,
} from "./bot-requests.ts";
import { botRequestsUiEnabled, pilotWake, type WakeCode } from "./bot-request-webhook.ts";
import { notifySavedBotRequest, type WakeContext } from "./bot-request-wake.ts";
import { DatabaseUnavailableError } from "./db.ts";
import { readJsonBody } from "./http.ts";
import { withBotManagementDb } from "./bot-management-db.ts";
import type { Env } from "./types.ts";
import { botDeadlinePolicy, botDeadlineWindow } from "./bot-request-deadlines.ts";
import { BotInboxUnavailableError, BotReviewError, INBOX_LIMIT, botInboxEnabled, inboxPageSchema, readBrowserBotInbox, reviewBrowserBotRequest, type InboxItem, type ReviewResult } from "./bot-inbox.ts";
import { inspectReferenceLines, REFERENCE_EDIT_MESSAGE } from "../../shared/bot-references.ts";
import { botDeadlineErrorMessage } from "../../shared/bot-deadline.ts";

export const BOT_REQUEST_PATH = /^\/api\/v1\/bot\/(?:requests(?:\/preview|\/assignees|\/[0-9a-f-]{36}\/(?:cancel|wake|review))?|inbox)$/;
const uuid = z.uuid();
const previewQuery = z.strictObject({
  source_kind: z.enum(["task", "document"]),
  source_id: z.string().regex(/^[1-9][0-9]{0,18}$/),
});
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store", "referrer-policy": "no-referrer" } });
const fail = (status: number, code: string, message: string) => json({ error: { code, message } }, status);

function requestError(error: BotRequestError): Response {
  const messages: Record<BotRequestError["code"], [number, string]> = {
    target_unavailable: [404, "対象を確認できません。"],
    reference_ambiguous: [422, REFERENCE_EDIT_MESSAGE],
    reference_unavailable: [422, "利用できない資料があります。選び直してください。"],
    version_conflict: [409, "対象が更新されました。確認し直してください。"],
    request_id_conflict: [409, "同じ操作IDで内容が違います。"],
    pending_request_exists: [409, "この接続には未処理の依頼があります。"],
    request_limit: [409, "未処理の依頼が上限に達しています。"],
    request_not_pending: [409, "この依頼は取り消せません。"],
    snapshot_too_large: [422, "渡す情報が上限を超えています。"],
    status_not_allowed: [422, "この作業の状態では依頼できません。"],
    assignee_unconfigured: [422, "この担当には接続がありません。保存しても届きません。"],
    assignee_conflict: [409, "この接続は別の担当に固定されています。"],
    assignee_pending: [409, "未処理の依頼があるため、この担当の接続は変えられません。"],
    invalid_deadline: [422, botDeadlineErrorMessage(error.minDueAt)],
    reply_unavailable: [404, "この依頼への返信を確認できません。対象と接続を確認してください。"],
    notification_unavailable: [422, "この接続は今すぐの通知に対応していません。Bot接続の設定を確認してください。"],
    overnight_unavailable: [422, "「朝までに」は利用できません。"],
    overnight_not_ready: [503, "「朝までに」は準備中です。依頼は保存していません。"],
    overnight_queue_full: [409, "この担当の今夜の依頼は10件までです。朝の処理が終わってから追加してください。"],
  };
  const [status, message] = messages[error.code];
  return json({ error: { code: error.code, message, ...(error.sourceHref ? { details: { source_href: error.sourceHref } } : error.code === "invalid_deadline" && error.minDueAt ? { details: { min_due_at: error.minDueAt } } : {}) } }, status);
}

function publicRequest(row: {
  draft_check?: InboxItem["draft_check"];
  source_attachment?: "none"|"title"|"body";
  id: string; source_kind: "task" | "document"; source_id: string; operation: string; state: string;
  target_status: string | null; created_at: Date | string; expires_at: Date | string;
  created_by_bot?: boolean; connection_id?: string; connection_disconnected?: boolean;
  request_mode?: string; due_at?: Date | string | null; conversation_id?: string; reply_to_request_id?: string | null;
  result_available?: boolean; result_title?: string | null; result_text?: string | null; result_text_truncated?: boolean;
  instruction?: string; result_id?: string | null; result_status?: string | null; wake_state?: string | null;
}) {
  const prompt = row.instruction == null ? undefined : inspectReferenceLines(row.instruction);
  const resultHref = row.state === "completed" && row.result_id && (!Object.hasOwn(row,"result_available") || row.result_available)
    ? row.operation === "create_document_draft" ? `/documents/${row.result_id}` : `/tasks/${row.source_id}`
    : null;
  return {
    id: row.id,
    source_kind: row.source_kind,
    source_id: row.source_id,
    source_href: row.source_kind === "task" ? `/tasks/${row.source_id}` : `/documents/${row.source_id}`,
    operation: row.operation,
    state: row.state,
    target_status: row.target_status,
    created_at: new Date(row.created_at).toISOString(),
    expires_at: new Date(row.expires_at).toISOString(),
    instruction: prompt?.text,
    ...(prompt?.needsEdit ? { reference_needs_edit: true } : {}),
    result_href: resultHref,
    ...(row.source_attachment ? {source_attachment:row.source_attachment} : {}),
    ...(resultHref && row.draft_check ? {draft_check:row.draft_check} : {}),
    wake_state: row.wake_state ?? null,
    ...(row.request_mode ? { request_mode: row.request_mode, due_at: row.due_at ? new Date(row.due_at).toISOString() : null, conversation_id: row.conversation_id, reply_to_request_id: row.reply_to_request_id ?? null } : {}),
    ...(Object.hasOwn(row,"result_text") ? {
      result_available: Boolean(resultHref),
      result_title: resultHref ? row.result_title ?? null : null,
      result_text: resultHref ? row.result_text ?? null : null,
      result_text_truncated: Boolean(resultHref && row.result_text_truncated),
    } : row.state === "completed" && !resultHref ? { result_available: false } : {}),
    ...(typeof row.created_by_bot === "boolean" ? { created_by_bot: row.created_by_bot } : {}),
    ...(row.connection_disconnected === true ? { connection_disconnected: true } : {}),
    ...(typeof row.connection_id === "string" ? { connection_id: row.connection_id } : {}),
  };
}

const iso = (value: Date | string | null) => value ? new Date(value).toISOString() : null;
function publicInboxItem(item: InboxItem) {
  return {
    id: item.id,
    source_kind: item.source_kind,
    source_id: item.source_id,
    source_href: item.source_kind === "task" ? `/tasks/${item.source_id}` : `/documents/${item.source_id}`,
    source_title: item.source_title,
    result_href: item.result_id ? `/documents/${item.result_id}` : null,
    result_title: item.result_title,
    ...(item.result_id && item.draft_check ? {draft_check:item.draft_check} : {}),
    completed_at: iso(item.completed_at),
    bot_name: item.bot_name,
    task: item.task_status ? { status: item.task_status, version: item.task_version } : null,
  };
}
function publicReview(result: ReviewResult) {
  return {
    request_id: result.request_id,
    decision: result.decision,
    reviewed_at: iso(result.reviewed_at),
    replayed: result.replayed,
    task_update: result.task_update,
    ...(result.task_update === "skipped" ? { task_message: "タスクは開いて確認してください" } : {}),
    reply: result.reply ? { ...(result.reply.usage_limited ? {usage_limited:true,usage_day:result.reply.usage_day} : {}), id: result.reply.id, request_mode: result.reply.request_mode, due_at: iso(result.reply.due_at) } : null,
  };
}
function reviewError(error: BotReviewError): Response {
  const messages: Record<BotReviewError["code"], [number, string]> = {
    review_not_found: [404, "見つかりません。"],
    review_exists: [409, "この依頼はもう確認済みです。"],
    review_not_allowed: [409, "この依頼は受け取り確認の対象ではありません。"],
  };
  const [status, message] = messages[error.code];
  return fail(status, error.code, message);
}

function allowedOrigin(request: Request, env: Env): boolean {
  const origin = request.headers.get("origin");
  return Boolean(origin && (env.FRONTEND_URLS ?? "").split(",").map(item => item.trim()).includes(origin));
}

export async function handleBotRequests(request: Request, env: Env, fetchImpl: typeof fetch = fetch, db: typeof withBotManagementDb = withBotManagementDb, ctx?: WakeContext): Promise<Response> {
  try {
    const context = new URL(request.url).pathname === "/api/v1/bot/context-pack";
    if (!botRequestsUiEnabled(env) || (context && !contextPacksEnabled(env))) return fail(404, "not_found", "見つかりません。");
    if (!botManagementReady(env)) return fail(503, "bot_disabled", "Bot接続は準備中です。");
    const session = await authenticate(request, env);
    const draftChecks = env.BOT_DRAFT_CHECKS_ENABLED === "true";
    if (!(await env.BOT_OAUTH_RATE!.limit({ key: `browser:${session.subject}` })).success) return fail(429, "rate_limited", "時間をおいて再試行してください。");
    const url = new URL(request.url);
    const conversations = botRequestConversationsEnabled(env);
    if (url.pathname === "/api/v1/bot/inbox") {
      // flag off or SQL missing means 404, and Home keeps its existing calls.
      if (!botInboxEnabled(env) || request.method !== "GET") return fail(404, "not_found", "見つかりません。");
      if ([...url.searchParams.keys()].some(key => url.searchParams.getAll(key).length !== 1)) return fail(400, "invalid_request", "リクエストが無効です。");
      const page = inboxPageSchema.parse(Object.fromEntries(url.searchParams));
      const inbox = await db(env, client => readBrowserBotInbox(client, session, page.cursor, draftChecks));
      return json({ items: inbox.items.map(publicInboxItem), count: inbox.count, limit: INBOX_LIMIT, next_cursor: inbox.next_cursor });
    }
    if (request.method === "GET" && url.pathname === "/api/v1/bot/requests") {
      const keys = [...url.searchParams.keys()];
      if (url.searchParams.has("conversation_id")) {
        if (!conversations) return fail(404, "not_found", "見つかりません。");
        const root = uuid.safeParse(url.searchParams.get("conversation_id"));
        if (!root.success || keys.length !== 1) return fail(400, "invalid_request", "リクエストが無効です。");
        const page = await db(env, client => readBrowserBotConversation(client, session, root.data.toLowerCase(), draftChecks));
        if (!page) return fail(404, "not_found", "見つかりません。");
        return json({ ...page, requests: page.requests.map(publicRequest) });
      }
      const source = keys.length === 0 ? null : previewQuery.safeParse({ source_kind: url.searchParams.get("source_kind"), source_id: url.searchParams.get("source_id") });
      if (source && (!source.success || keys.some(key => !["source_kind", "source_id"].includes(key) || url.searchParams.getAll(key).length !== 1))) {
        return fail(400, "invalid_request", "リクエストが無効です。");
      }
      const page = await db(env, client => listBrowserBotRequests(client, session, source?.success ? source.data : undefined, conversations, draftChecks));
      return json({
        requests: page.requests.map(publicRequest), truncated: page.truncated,
        ...(source?.success && source.data.source_kind === "task"
          ? { latest_draft_href: page.latest_draft_id ? `/documents/${page.latest_draft_id}` : null } : {}),
      });
    }
    if (request.method === "GET" && url.pathname === "/api/v1/bot/requests/preview") {
      const parsed = previewQuery.safeParse({ source_kind: url.searchParams.get("source_kind"), source_id: url.searchParams.get("source_id") });
      if (!parsed.success || [...url.searchParams.keys()].some(key => url.searchParams.getAll(key).length !== 1)) return fail(400, "invalid_request", "リクエストが無効です。");
      const assignees = botRequestAssigneesEnabled(env);
      const overnight = botRequestOvernightEnabled(env);
      const { preview, ready, overnightQueue } = await db(env, async client => ({ preview: await previewBrowserBotRequest(client, session, parsed.data, { assignees, muse: botRequestMuseEnabled(env) }),
        ready: conversations && await conversationStorageReady(client),
        overnightQueue: overnight ? await readBrowserOvernightQueue(client, session) : null }));
      const target = assignees ? preview.assignees?.find(assignee => assignee.slot === "muse")?.connection_id : preview.connections[0]?.id;
      const policy = botDeadlinePolicy(env), now = Date.now();
      return json({
        ...preview,
        ...(conversations ? { request_options: { enabled: ready, ...botDeadlineWindow(Boolean(target && pilotWake(env, session.subject, target)), policy, now) } } : {}),
        ...(overnightQueue ? { overnight: { enabled: ready && overnightQueue.ready, limit: overnightQueue.limit, queues: overnightQueue.queues } } : {}),
        attachment_limit: 16384,
        connections: preview.connections.map(connection => ({
          ...connection,
          can_wake: pilotWake(env, session.subject, connection.id),
          ...(conversations ? { deadline_window: botDeadlineWindow(pilotWake(env, session.subject, connection.id), policy, now) } : {}),
        })),
        ...(preview.assignees ? {
          assignees: preview.assignees.map(assignee => ({
            ...assignee,
            can_wake: assignee.connection_id ? pilotWake(env, session.subject, assignee.connection_id) : false,
          })),
        } : {}),
      });
    }
    if (url.pathname === "/api/v1/bot/requests/assignees") {
      if (!botRequestAssigneesEnabled(env)) return fail(404, "not_found", "見つかりません。");
      if (request.method === "GET") {
        if (url.search) return fail(400, "invalid_request", "リクエストが無効です。");
        const choices = await db(env, client => listBrowserBotAssignees(client, session, { muse: botRequestMuseEnabled(env) }));
        return json({
          ...choices,
          connections: choices.connections.map(connection => ({ ...connection, can_wake: pilotWake(env, session.subject, connection.id) })),
          ...(choices.assignees ? { assignees: choices.assignees.map(assignee => ({ ...assignee, can_wake: assignee.connection_id ? pilotWake(env, session.subject, assignee.connection_id) : false })) } : {}),
        });
      }
      if (request.method !== "PUT" || !allowedOrigin(request, env) || url.search || request.headers.get("content-type")?.split(";")[0].trim() !== "application/json") {
        return fail(400, "invalid_request", "リクエストが無効です。");
      }
      const body = await readJsonBody(request, 1024);
      if (body instanceof Response) return body;
      const route = await db(env, client => bindAssigneeRoute(client, session, body, { muse: botRequestMuseEnabled(env) }));
      return json({ route });
    }
    if (request.method !== "POST" || !allowedOrigin(request, env) || url.search || request.headers.get("content-type")?.split(";")[0].trim() !== "application/json") {
      return fail(400, "invalid_request", "リクエストが無効です。");
    }
    const body = await readJsonBody(request, 8192);
    if (body instanceof Response) {
      if (context) body.headers.set("cache-control", "no-store");
      return body;
    }
    if (context) {
      const input = contextPackSchema.parse(body);
      return json(await db(env, client => queryBrowserContextPack(client, session, input, env.MCP_STYLE_NOTE_ENABLED === "true", env)));
    }
    const cancel = url.pathname.match(/^\/api\/v1\/bot\/requests\/([0-9a-f-]{36})\/cancel$/);
    if (cancel) {
      if (!uuid.safeParse(cancel[1]).success || body && typeof body === "object" && !Array.isArray(body) && Object.keys(body).length !== 0) return fail(400, "invalid_request", "リクエストが無効です。");
      const saved = await db(env, client => cancelBrowserBotRequest(client, session, cancel[1]));
      return json({ request: publicRequest(saved), wake: "skipped" satisfies WakeCode });
    }
    const review = url.pathname.match(/^\/api\/v1\/bot\/requests\/([0-9a-f-]{36})\/review$/);
    if (review) {
      if (!botInboxEnabled(env)) return fail(404, "not_found", "見つかりません。");
      if (!uuid.safeParse(review[1]).success) return fail(400, "invalid_request", "リクエストが無効です。");
      const result = await db(env, client => reviewBrowserBotRequest(client, session, review[1], body, {
        overnight: botRequestOvernightEnabled(env), canNotify: id => pilotWake(env, session.subject, id), usage: env, deadlinePolicy: botDeadlinePolicy(env),
      }));
      // A redo reply is a normal saved request; wake it like a create. Failure never undoes the review.
      if (result.reply && result.reply.request_mode !== "overnight" && !result.replayed) {
        try { await db(env, client => notifySavedBotRequest(client, session, env, result.reply!.id, "initial", fetchImpl)); }
        catch { console.error("[bot-request-wake] delivery failed"); }
      }
      return json({ review: publicReview(result) });
    }
    const wake = url.pathname.match(/^\/api\/v1\/bot\/requests\/([0-9a-f-]{36})\/wake$/);
    if (wake) {
      if (!uuid.safeParse(wake[1]).success || body && typeof body === "object" && !Array.isArray(body) && Object.keys(body).length !== 0) return fail(400, "invalid_request", "リクエストが無効です。");
      const code = await db(env, client => notifySavedBotRequest(client, session, env, wake[1], "retry", fetchImpl));
      return json({ wake: code });
    }
    if (url.pathname !== "/api/v1/bot/requests") return fail(404, "not_found", "見つかりません。");
    return await db(env, async client => {
      const { replayed, ...saved } = await createBrowserBotRequest(client, session, body, {
        assignees: botRequestAssigneesEnabled(env), muse: botRequestMuseEnabled(env), conversations,
        overnight: botRequestOvernightEnabled(env), canNotify: id => pilotWake(env, session.subject, id),
        usage: env, deadlinePolicy: botDeadlinePolicy(env),
      });
      // The save is committed. Skip ineligible destinations without a second
      // transaction. The wake claim independently verifies the stored connection.
      // Overnight requests have no immediate wake. Clients show "skipped" as already accepted.
      let wake: WakeCode = "unconfigured";
      if (saved.request_mode !== "overnight" && body && typeof body === "object" && "connection_id" in body &&
          typeof body.connection_id === "string" && pilotWake(env, session.subject, body.connection_id)) {
        try {
          const background = ctx && saved.source_kind === "task" ? { ctx, db } : undefined;
          wake = await notifySavedBotRequest(client, session, env, saved.id, "initial", fetchImpl, undefined, background);
        } catch {
          console.error("[bot-request-wake] delivery failed");
          wake = "unknown";
        }
      }
      return json({ request: publicRequest(saved), wake, replayed, ...(saved.usage_limited ? {usage_limited:true,usage_day:saved.usage_day} : saved.usage_deferred ? {usage_deferred:true} : {}) });
    });
  } catch (error) {
    if (error instanceof BotRequestError) return requestError(error);
    if (error instanceof BotReviewError) return reviewError(error);
    if (error instanceof BotInboxUnavailableError) return fail(404, "not_found", "見つかりません。");
    if (error instanceof ZodError) return fail(400, "invalid_request", "リクエストが無効です。");
    if (error instanceof AuthenticationError) return fail(401, "unauthorized", "認証が必要です。");
    if (error instanceof AuthenticationServiceUnavailableError || error instanceof DatabaseUnavailableError) return fail(503, "temporarily_unavailable", "認証を確認できませんでした。");
    console.error("[bot-request] request failed");
    return fail(503, "temporarily_unavailable", "依頼を処理できませんでした。再試行してください。");
  }
}
