// Cloudflare Workers Rate Limiting binding (`ratelimits` in wrangler.jsonc).
export interface RateLimitBinding {
  limit(input: { key: string }): Promise<{ success: boolean }>;
}

export interface BotOAuthNamespace { idFromName(name: string): unknown; get(id: unknown): { fetch(request: Request): Promise<Response> } }
export interface Env {
  DOCUMENT_SHEETS_ENABLED?: string;
  BOT_OAUTH_ENABLED?: string;
  /** Explicit opt-in after SQL and client-compatibility checks. Unset/other values keep legacy 400-only reuse rejection. */
  BOT_REFRESH_REUSE_REVOKE_ENABLED?: string;
  /** "true" only: also accept the legacy fresh-password re-auth for the first Bot passkey (併用). Default: TOTP (aal2) only. */
  BOT_PASSKEY_PASSWORD_REAUTH_ENABLED?: string;
  BOT_CONSENT_FRONTEND_ORIGIN?: string;
  OAUTH_KV?: unknown;
  BOT_OAUTH_STATE?: BotOAuthNamespace;
  BOT_OAUTH_RATE?: RateLimitBinding;
  MCP_ENABLED?: string;
  MCP_READ_ENABLED?: string;
  /** Explicit opt-in after SQL/consent readiness; never expands an existing grant. */
  MCP_DOCUMENT_READ_ENABLED?: string;
  MCP_BOT_REQUEST_CREATE_ENABLED?: string;
  /** "true" only, on top of the write plane. Never adds documents:append to existing connections. */
  MCP_DOCUMENT_APPEND_ENABLED?: string;
  MCP_CONTEXT_PACK_ENABLED?: string;
  CONTEXT_SEMANTIC_ENABLED?: string;
  AI_USAGE_ENABLED?: string;
  AI_USAGE_DAILY_LIMITS?: string;
  APP_AI_ENABLED?: string;
  APP_AI_MODEL?: string;
  BOT_DRAFT_CHECKS_ENABLED?: string;
  DRAFT_CHECK_MODEL?: string;
  AI?: { run(model: string, input: {text: string[]} | {
    messages: {role: "system"|"user"; content: string}[]; max_tokens: number; temperature: number
  }): Promise<unknown> };
  VECTORIZE?: {
    upsert(rows: {id:string; namespace:string; values:number[]}[]): Promise<unknown>;
    deleteByIds(ids:string[]): Promise<unknown>;
    getByIds(ids:string[]): Promise<unknown>;
    query(vector:number[], options:{namespace:string; topK:number; returnValues:false; returnMetadata:"none"}): Promise<unknown>;
  };
  CONTEXT_QUEUE?: { send(body: {revision:string; lease:string}): Promise<unknown> };
  MCP_STYLE_NOTE_ENABLED?: string;
  BOT_REQUEST_MUSE_ENABLED?: string;
  /** Opt-in fixed-field diagnostics; enabled only by generated isolated STG config. */
  MCP_DIAGNOSTICS_ENABLED?: string;
  MCP_WRITE_ENABLED?: string;
  /** "true" only. Does not add bot_requests:read to existing connections. */
  MCP_BOT_REQUESTS_ENABLED?: string;
  /** "true" only. Browser request screens and routes stay hidden otherwise. */
  BOT_REQUESTS_UI_ENABLED?: string;
  /** Opt-in only after conversation SQL is applied; adds deadline and reply-thread fields. */
  BOT_REQUEST_CONVERSATIONS_ENABLED?: string;
  /** . "true" only, and only together with conversations. Adds request_mode=overnight (朝までに). */
  BOT_REQUEST_OVERNIGHT_ENABLED?: string;
  BOT_INBOX_ENABLED?: string;
  /** Optional timing guidance in ms; unset/invalid values use code defaults. */
  BOT_REQUEST_TARGET_FETCH_INTERVAL_MS?: string;
  BOT_REQUEST_RECOMMENDED_DUE_OFFSET_MS?: string;
  /** "true" only. Assignee slots stay hidden, and list/complete keep the connection scope. */
  BOT_REQUEST_ASSIGNEES_ENABLED?: string;
  /** "true" only. Does not call the routine webhook unless the pilot subject and connection also match. */
  BOT_REQUESTS_WEBHOOK_ENABLED?: string;
  BOT_REQUESTS_WEBHOOK_URL?: string;
  /** Official origin, separate from the destination URL. Example shape only: https://host */
  BOT_REQUESTS_WEBHOOK_ORIGIN?: string;
  /** Official path, separate from the destination URL. Must match the URL pathname exactly. */
  BOT_REQUESTS_WEBHOOK_PATH?: string;
  BOT_REQUESTS_WEBHOOK_KEY?: string;
  BOT_REQUESTS_PILOT_SUBJECT?: string;
  BOT_REQUESTS_PILOT_CONNECTION_ID?: string;
  BOT_REQUESTS_OVERNIGHT_SUBJECT?: string;
  BOT_REQUESTS_OVERNIGHT_CONNECTION_ID?: string;
  BOT_REQUESTS_OVERNIGHT_WEBHOOK_URL?: string;
  BOT_REQUESTS_OVERNIGHT_WEBHOOK_ORIGIN?: string;
  BOT_REQUESTS_OVERNIGHT_WEBHOOK_PATH?: string;
  BOT_REQUESTS_OVERNIGHT_WEBHOOK_KEY?: string;
  MCP_AUDIT_POLICY_APPROVED?: string;
  MCP_RATE_WRITE?: RateLimitBinding;
  MCP_CURSOR_SECRET?: string;
  MCP_RATE_IP?: RateLimitBinding;
  MCP_RATE_READ?: RateLimitBinding;
  MCP_PUBLIC_ORIGIN?: string;
  BOT_OAUTH_ISSUER?: string;
  /** Private service binding. Never a caller-supplied URL or decoded request props. */
  BOT_AUTH?: { verifyAccessToken(token: string, resource: string): Promise<unknown> };
  FRONTEND_URLS?: string;
  SUPABASE_URL?: string;
  SUPABASE_SERVICE_ROLE_KEY?: string;
  SUPABASE_SECRET_KEY?: string;
  SUPABASE_JWT_SECRET?: string;
  RATE_LIMIT_API?: RateLimitBinding;
  RATE_LIMIT_EVENTS?: RateLimitBinding;
  RATE_LIMIT_IP?: RateLimitBinding;
  /** Obsidian 取り込み（1リクエスト50件）専用の予算。 */
  RATE_LIMIT_IMPORT?: RateLimitBinding;
  SECRET_KEY_BASE?: string;
  CONTENT_PROTECTION_KEY?: string;
  GOOGLE_CALENDAR_CLIENT_ID?: string;
  GOOGLE_CALENDAR_CLIENT_SECRET?: string;
  GOOGLE_CALENDAR_OAUTH_REDIRECT_URI?: string;
  NOTION_CLIENT_ID?: string;
  NOTION_CLIENT_SECRET?: string;
  NOTION_OAUTH_REDIRECT_URI?: string;
  HYPERDRIVE?: { connectionString: string };
  HYPERDRIVE_WRITER?: { connectionString: string };
  WEB_PUSH_VAPID_PUBLIC_KEY?: string;
  WEB_PUSH_VAPID_PRIVATE_KEY?: string;
  WEB_PUSH_VAPID_SUBJECT?: string;
  /** アクセス異常の集計（Workers KV）。未設定なら検知も通知もしない。 */
  SECURITY_MONITOR_KV?: import("./security-monitor.ts").KVNamespaceLike;
  /** Slack incoming webhook（Worker secret）。未設定なら送らない。値はログに出さない。 */
  SECURITY_ALERT_SLACK_WEBHOOK_URL?: string;
  /** しきい値（任意。未設定なら既定値）。 */
  SECURITY_ALERT_AUTH_FAILURES_PER_5M?: string;
  SECURITY_ALERT_RATE_LIMITED_PER_5M?: string;
  SECURITY_ALERT_ID_WALK_DISTINCT_PER_5M?: string;
  SECURITY_ALERT_DEDUPE_SECONDS?: string;
  /** UTC 日あたりの KV put 予算。通知用の余裕を残して既定 900。 */
  SECURITY_ALERT_DAILY_PUTS?: string;
}

export interface AuthenticatedSession {
  kind: "browser";
  subject: string;
  role: "authenticated";
  claims: { email?: string; name?: string };
  /** Signed Supabase claims only; never user_metadata or browser-supplied assurance. */
  authentication?: {
    sessionId: string;
    methods: { method: string; timestamp: number }[];
    /** Supabase Authenticator Assurance Level from the signed JWT `aal` claim. Anything other than "aal2" is treated as "aal1". */
    aal: "aal1" | "aal2";
  };
}

export type BotScope = "tasks:read" | "resume:read" | "documents:draft:create" | "tasks:status:update" | "bot_requests:read" | "documents:read" | "bot_requests:create" | "documents:append" | "context:read";
export interface VerifiedBotToken {
  subject: string;
  connectionId: string;
  clientId: string;
  providerGrantId: string;
  issuer: string;
  resource: string;
  scopes: BotScope[];
  consentVersion: number;
  expiresAt: number;
}
export interface BotSession {
  kind: "bot";
  userId: string;
  subject: string;
  connectionId: string;
  scopes: BotScope[];
  expiresAt?: number;
}
