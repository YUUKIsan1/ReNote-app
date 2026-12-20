import { ZodError } from "zod";
import { authenticate, AuthenticationError, AuthenticationServiceUnavailableError } from "./auth.ts";
import { withBotManagementDb } from "./bot-management-db.ts";
import { readBrowserStyleSettings, saveBrowserStyleSettings, BotStyleUnavailableError, BotStyleTargetError } from "./bot-style.ts";
import { readJsonBody } from "./http.ts";
import type { Env } from "./types.ts";
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store", "referrer-policy": "no-referrer" } });
const fail = (status: number, code: string, message: string) => json({ error: { code, message } }, status);
export async function handleBotStyleSettings(request: Request, env: Env, db: typeof withBotManagementDb = withBotManagementDb) {
  try {
    if (env.MCP_STYLE_NOTE_ENABLED !== "true") return fail(404, "not_found", "見つかりません。");
    const session = await authenticate(request, env);
    if (!env.BOT_OAUTH_RATE) return fail(503, "bot_style_unavailable", "準備中です。");
    if (!(await env.BOT_OAUTH_RATE.limit({ key: `browser:${session.subject}` })).success) return fail(429, "rate_limited", "時間をおいて再試行してください。");
    if (new URL(request.url).search) return fail(400, "invalid_request", "リクエストが無効です。");
    if (request.method === "GET") return json(await db(env, c => readBrowserStyleSettings(c, session)));
    const origin = request.headers.get("origin");
    if (!origin || !(env.FRONTEND_URLS ?? "").split(",").map(s => s.trim()).includes(origin)) return fail(403, "invalid_origin", "接続元を確認できません。");
    if (request.method !== "PUT" || request.headers.get("content-type")?.split(";")[0].trim() !== "application/json") return fail(400, "invalid_request", "リクエストが無効です。");
    const body = await readJsonBody(request, 1024);
    if (body instanceof Response) { body.headers.set("cache-control", "no-store"); body.headers.set("referrer-policy", "no-referrer"); return body; }
    return json(await db(env, c => saveBrowserStyleSettings(c, session, body)));
  } catch (error) {
    if (error instanceof AuthenticationError) return fail(401, "unauthorized", "認証が必要です。");
    if (error instanceof ZodError) return fail(400, "invalid_request", "選択内容を確認してください。");
    if (error instanceof BotStyleTargetError) return fail(404, error.code, "選べないドキュメントです。本人のページ・シートを選び直してください。");
    if (error instanceof BotStyleUnavailableError) return fail(503, "bot_style_unavailable", "準備中です。");
    if (error instanceof AuthenticationServiceUnavailableError) return fail(503, "temporarily_unavailable", "認証を確認できませんでした。");
    // No exception text, IDs, bodies or feedback notes enter logs/telemetry.
    return fail(503, "temporarily_unavailable", "設定を確認できませんでした。再取得してください。");
  }
}
