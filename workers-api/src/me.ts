import type { PoolClient } from "pg";
import { castBoolean, isPublicUrl, normalizeUsername } from "./user-profile-validation.ts";

const SOCIAL_LINK_KEYS = ["x", "github", "website"] as const;
const RANGE_VALUES = new Set(["7d", "30d", "90d", "all"]);
export const RAILS_CALENDAR_TIME_ZONE = "Asia/Tokyo";
const TOKYO_OFFSET = "+09:00";
const HEATMAP_DAYS = 371;

/** Rails `config.time_zone = "Tokyo"` calendar date (YYYY-MM-DD). */
export function calendarDateKey(instant: Date, timeZone = RAILS_CALENDAR_TIME_ZONE): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(instant);
}

export function calendarDayStartUtc(dateKey: string, timeZone = RAILS_CALENDAR_TIME_ZONE): Date {
  if (timeZone !== "Asia/Tokyo") throw new Error(`unsupported calendar time zone: ${timeZone}`);
  return new Date(`${dateKey}T00:00:00${TOKYO_OFFSET}`);
}

export function shiftCalendarDate(dateKey: string, days: number, timeZone = RAILS_CALENDAR_TIME_ZONE): string {
  return calendarDateKey(new Date(calendarDayStartUtc(dateKey, timeZone).getTime() + days * 24 * 60 * 60 * 1000), timeZone);
}

/** Rails stores datetime as UTC-naive timestamps; DATE() is UTC unless converted. */
export function tokyoDateSql(column: string): string {
  return `(${column} AT TIME ZONE 'UTC' AT TIME ZONE '${RAILS_CALENDAR_TIME_ZONE}')::date`;
}

function iso(value: unknown): string | null {
  if (value == null) return null;
  const date = value instanceof Date ? value : new Date(String(value));
  return date.toISOString().replace(/\.\d{3}Z$/, "Z");
}

function truncate(text: string, length: number): string {
  if ([...text].length <= length) return text;
  const omission = "...";
  const keep = Math.max(0, length - omission.length);
  return `${[...text].slice(0, keep).join("")}${omission}`;
}

function normalizeSocialLinks(value: unknown): Record<(typeof SOCIAL_LINK_KEYS)[number], string> {
  const source = value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
  return Object.fromEntries(
    SOCIAL_LINK_KEYS.map((key) => [key, String(source[key] ?? "")]),
  ) as Record<(typeof SOCIAL_LINK_KEYS)[number], string>;
}

function resolveRange(raw?: string | null) {
  const value = RANGE_VALUES.has(String(raw ?? "")) ? String(raw) : "30d";
  const endedAt = new Date();
  if (value === "all") {
    return {
      value,
      startedAt: new Date(0),
      endedAt,
      previousStartedAt: new Date(0),
      previousEndedAt: new Date(0),
      allTime: true,
    };
  }
  const days = Number(value.replace(/d$/, ""));
  const startedAt = new Date(endedAt.getTime() - days * 24 * 60 * 60 * 1000);
  const previousEndedAt = startedAt;
  const previousStartedAt = new Date(startedAt.getTime() - days * 24 * 60 * 60 * 1000);
  return { value, startedAt, endedAt, previousStartedAt, previousEndedAt, allTime: false };
}

function trendPct(current: number, previous: number): number {
  if (previous === 0 && current === 0) return 0;
  if (previous === 0) return 100;
  return Math.round(((current - previous) / previous) * 100);
}

function metric(label: string, current: number, previous: number) {
  return { value: current, label, trend_pct: trendPct(current, previous) };
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid]!;
  return Math.round((sorted[mid - 1]! + sorted[mid]!) / 2);
}

async function loadUserRow(client: PoolClient, userId: string, lock = false) {
  const result = await client.query(
    `SELECT id, email, display_name, bio, username, public_id, avatar_url, social_links,
            notifications_enabled, pilot_statement, created_at
     FROM users WHERE id = $1::bigint LIMIT 1${lock ? " FOR UPDATE" : ""}`,
    [userId],
  );
  return result.rows[0] ?? null;
}

function serializeUser(row: Record<string, unknown>, lastSeenAt = new Date()) {
  const username = String(row.username ?? "");
  return {
    id: String(row.id),
    email: row.email,
    display_name: row.display_name,
    bio: row.bio,
    username: row.username,
    public_id: row.public_id,
    initials: username.slice(0, 2).toUpperCase() || "U",
    avatar_url: row.avatar_url,
    social_links: normalizeSocialLinks(row.social_links),
    notifications_enabled: row.notifications_enabled,
    pilot_statement: row.pilot_statement,
    created_at: iso(row.created_at),
    last_seen_at: iso(lastSeenAt),
  };
}

export class MeValidationError extends Error {
  details: Record<string, string[]>;
  constructor(details: Record<string, string[]>) {
    super("Validation failed");
    this.name = "MeValidationError";
    this.details = details;
  }
}

function hasOwn(value: Record<string, unknown>, key: string) {
  return Object.prototype.hasOwnProperty.call(value, key);
}

export async function updateMeProfile(client: PoolClient, userId: string, input: Record<string, unknown>) {
  const nested = input.user;
  if (!nested || typeof nested !== "object" || Array.isArray(nested) || Object.keys(nested).length === 0) {
    throw new MeValidationError({ user: ["is required"] });
  }
  const data = nested as Record<string, unknown>;
  const supplied = (key: string) => hasOwn(data, key);

  await client.query("BEGIN");
  try {
    const current = await loadUserRow(client, userId, true);
    if (!current) throw new Error("User not found");
    const displayName = supplied("display_name") ? String(data.display_name ?? "") : String(current.display_name ?? "");
    const username = supplied("username") ? normalizeUsername(data.username) : String(current.username ?? "");
    const bio = supplied("bio") ? String(data.bio ?? "") : String(current.bio ?? "");
    const pilotStatement = supplied("pilot_statement") ? String(data.pilot_statement ?? "") : String(current.pilot_statement ?? "");
    const avatarUrl = supplied("avatar_url") ? data.avatar_url == null ? null : String(data.avatar_url) : current.avatar_url;
    const notificationsEnabled = supplied("notifications_enabled") ? castBoolean(data.notifications_enabled) : current.notifications_enabled;
    const rawLinks = supplied("social_links") && data.social_links && typeof data.social_links === "object" && !Array.isArray(data.social_links)
      ? data.social_links as Record<string, unknown> : null;
    const socialLinks = rawLinks
      ? Object.fromEntries(["x", "github", "website"].filter((key) => hasOwn(rawLinks, key)).map((key) => [key, String(rawLinks[key] ?? "")]))
      : current.social_links;
    const details: Record<string, string[]> = {};
    if (!displayName.trim()) details.display_name = ["can't be blank"];
    if (!/^[a-z0-9_]{3,32}$/.test(username)) details.username = ["is invalid"];
    if ([...bio].length > 240) details.bio = ["is too long (maximum is 240 characters)"];
    if ([...pilotStatement].length > 80) details.pilot_statement = ["is too long (maximum is 80 characters)"];
    if (!isPublicUrl(avatarUrl)) details.avatar_url = ["は http または https のURLで入力してください"];
    if (socialLinks && typeof socialLinks === "object") {
      const invalid = Object.entries(socialLinks).find(([, value]) => !isPublicUrl(value));
      if (invalid) details.social_links = [`の${invalid[0]}は http または https のURLで入力してください`];
    }
    if (Object.keys(details).length) throw new MeValidationError(details);
    const duplicate = await client.query("SELECT 1 FROM users WHERE LOWER(username) = $1 AND id <> $2::bigint LIMIT 1", [username, userId]);
    if (duplicate.rows[0]) throw new MeValidationError({ username: ["has already been taken"] });
    const updated = await client.query(`UPDATE users SET display_name = $2, username = $3, bio = $4,
      pilot_statement = $5, avatar_url = $6, notifications_enabled = $7, social_links = $8::jsonb, updated_at = NOW()
      WHERE id = $1::bigint RETURNING id, email, display_name, bio, username, public_id, avatar_url,
      social_links, notifications_enabled, pilot_statement, created_at`,
    [userId, displayName, username, bio, pilotStatement, avatarUrl, notificationsEnabled, JSON.stringify(socialLinks ?? {})]);
    await client.query("COMMIT");
    return { user: serializeUser(updated.rows[0]) };
  } catch (error) {
    await client.query("ROLLBACK");
    if ((error as { code?: string }).code === "23505") throw new MeValidationError({ username: ["has already been taken"] });
    throw error;
  }
}

export async function queryMeProfile(client: PoolClient, userId: string) {
  const row = await loadUserRow(client, userId);
  if (!row) return null;
  return { user: serializeUser(row) };
}

async function countInRange(
  client: PoolClient,
  sqlWithCol: string,
  column: string,
  userId: string,
  range: ReturnType<typeof resolveRange>,
  usePrevious = false,
) {
  if (range.allTime) {
    const result = await client.query(sqlWithCol.replace("__RANGE__", "TRUE"), [userId]);
    return Number(result.rows[0]?.count ?? 0);
  }
  const start = usePrevious ? range.previousStartedAt : range.startedAt;
  const end = usePrevious ? range.previousEndedAt : range.endedAt;
  const result = await client.query(
    sqlWithCol.replace("__RANGE__", `${column} BETWEEN $2 AND $3`),
    [userId, start.toISOString(), end.toISOString()],
  );
  return Number(result.rows[0]?.count ?? 0);
}

async function revisionsMedian(client: PoolClient, userId: string, range: ReturnType<typeof resolveRange>, usePrevious = false) {
  const rangeSql = range.allTime
    ? "TRUE"
    : "e.created_at BETWEEN $2 AND $3";
  const values: unknown[] = [userId];
  if (!range.allTime) {
    const start = usePrevious ? range.previousStartedAt : range.startedAt;
    const end = usePrevious ? range.previousEndedAt : range.endedAt;
    values.push(start.toISOString(), end.toISOString());
  }
  const result = await client.query(
    `SELECT t.revision_count
     FROM tasks t
     WHERE t.user_id = $1::bigint
       AND t.id IN (
         SELECT DISTINCT e.task_id
         FROM task_status_events e
         JOIN tasks tt ON tt.id = e.task_id
         WHERE tt.user_id = $1::bigint
           AND e.to_status = 'revising'
           AND ${rangeSql}
       )`,
    values,
  );
  return median(result.rows.map((row) => Number(row.revision_count)));
}

async function instruments(client: PoolClient, userId: string, range: ReturnType<typeof resolveRange>) {
  const judgmentsSql = `SELECT COUNT(*)::int AS count FROM tasks WHERE user_id = $1::bigint AND status = 'approved' AND (__RANGE__)`;
  const delegatedSql = `SELECT COUNT(*)::int AS count FROM tasks WHERE user_id = $1::bigint AND (__RANGE__)`;
  const memosSql = `SELECT COUNT(*)::int AS count FROM memos WHERE user_id = $1::bigint AND status = 'stored' AND (__RANGE__)`;

  const [
    currentJudgments, previousJudgments,
    currentDelegated, previousDelegated,
    currentMemos, previousMemos,
    currentRevisions, previousRevisions,
  ] = await Promise.all([
    countInRange(client, judgmentsSql, "approved_at", userId, range, false),
    countInRange(client, judgmentsSql, "approved_at", userId, range, true),
    countInRange(client, delegatedSql, "created_at", userId, range, false),
    countInRange(client, delegatedSql, "created_at", userId, range, true),
    countInRange(client, memosSql, "created_at", userId, range, false),
    countInRange(client, memosSql, "created_at", userId, range, true),
    revisionsMedian(client, userId, range, false),
    revisionsMedian(client, userId, range, true),
  ]);

  return {
    judgments: metric("approvals", currentJudgments, previousJudgments),
    delegated: metric("to AI", currentDelegated, previousDelegated),
    revisions_median: metric("median", currentRevisions, previousRevisions),
    memos_kept: metric("stored", currentMemos, previousMemos),
  };
}

function calendarDayKeyFromRow(value: unknown): string {
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}/.test(value)) return value.slice(0, 10);
  if (value instanceof Date && !Number.isNaN(value.getTime())) return calendarDateKey(value, "UTC");
  return "";
}

async function streak(client: PoolClient, userId: string, now: Date) {
  const result = await client.query(
    `SELECT day::text AS day FROM (
       SELECT ${tokyoDateSql("approved_at")} AS day FROM tasks
       WHERE user_id = $1::bigint AND status = 'approved' AND approved_at IS NOT NULL
       UNION
       SELECT ${tokyoDateSql("created_at")} AS day FROM memos
       WHERE user_id = $1::bigint AND status = 'stored'
     ) days
     ORDER BY day DESC`,
    [userId],
  );
  const active = new Set(result.rows.map((row) => calendarDayKeyFromRow(row.day)).filter(Boolean));
  let count = 0;
  let cursor = calendarDateKey(now);
  while (active.has(cursor)) {
    count += 1;
    cursor = shiftCalendarDate(cursor, -1);
  }
  return count;
}

async function pinnedChannels(client: PoolClient, userId: string) {
  const result = await client.query(
    `SELECT c.id, c.name, c.slug, c.color,
            (
              SELECT COUNT(*)::int FROM memo_channels mc
              WHERE mc.channel_id = c.id AND mc.source IN ('user', 'ai_approved')
            ) AS memo_count
     FROM channels c
     WHERE c.user_id = $1::bigint AND c.pinned = TRUE
     ORDER BY c.position ASC, c.created_at ASC
     LIMIT 3`,
    [userId],
  );
  return result.rows.map((row) => ({
    id: row.id,
    name: row.name,
    slug: row.slug,
    color: row.color,
    memo_count: Number(row.memo_count),
  }));
}

function channelPayload(row: { id: unknown; name: unknown; slug: unknown; color: unknown } | null) {
  if (!row || row.id == null) return null;
  return { id: row.id, name: row.name, slug: row.slug, color: row.color };
}

async function recentFlights(client: PoolClient, userId: string, range: ReturnType<typeof resolveRange>) {
  const rangeClause = range.allTime ? "TRUE" : "created_at BETWEEN $2 AND $3";
  const values: unknown[] = [userId];
  if (!range.allTime) values.push(range.startedAt.toISOString(), range.endedAt.toISOString());

  const tasks = await client.query(
    `SELECT t.id, t.title, t.status, t.created_at, t.approved_at,
            c.id AS channel_id, c.name AS channel_name, c.slug AS channel_slug, c.color AS channel_color
     FROM tasks t
     LEFT JOIN memos m ON m.id = t.source_memo_id
     LEFT JOIN LATERAL (
       SELECT ch.id, ch.name, ch.slug, ch.color
       FROM memo_channels mc
       JOIN channels ch ON ch.id = mc.channel_id
       WHERE mc.memo_id = m.id AND mc.source IN ('user', 'ai_approved')
       ORDER BY mc.id
       LIMIT 1
     ) c ON TRUE
     WHERE t.user_id = $1::bigint AND ${rangeClause.replaceAll("created_at", "t.created_at")}
     ORDER BY t.created_at DESC
     LIMIT 20`,
    values,
  );

  const memos = await client.query(
    `SELECT m.id, coalesce(m.protection_label,m.memo_text) AS memo_text, m.status, m.created_at,
            c.id AS channel_id, c.name AS channel_name, c.slug AS channel_slug, c.color AS channel_color
     FROM memos m
     LEFT JOIN LATERAL (
       SELECT ch.id, ch.name, ch.slug, ch.color
       FROM memo_channels mc
       JOIN channels ch ON ch.id = mc.channel_id
       WHERE mc.memo_id = m.id AND mc.source IN ('user', 'ai_approved')
       ORDER BY mc.id
       LIMIT 1
     ) c ON TRUE
     WHERE m.user_id = $1::bigint AND ${rangeClause.replaceAll("created_at", "m.created_at")}
     ORDER BY m.created_at DESC
     LIMIT 20`,
    values,
  );

  const suggestions = await client.query(
    `SELECT mc.id, mc.created_at, m.id AS memo_id,
            ch.id AS channel_id, ch.name AS channel_name, ch.slug AS channel_slug, ch.color AS channel_color
     FROM memo_channels mc
     JOIN memos m ON m.id = mc.memo_id
     JOIN channels ch ON ch.id = mc.channel_id
     WHERE m.user_id = $1::bigint
       AND mc.source = 'ai_suggested'
       AND ${rangeClause.replaceAll("created_at", "mc.created_at")}
     ORDER BY mc.created_at DESC
     LIMIT 20`,
    values,
  );

  const events = [
    ...tasks.rows.map((row) => ({
      id: `task-${row.id}`,
      kind: row.status === "approved" ? "approved" : row.status,
      title: row.title,
      channel: channelPayload({
        id: row.channel_id, name: row.channel_name, slug: row.channel_slug, color: row.channel_color,
      }),
      created_at: iso(row.approved_at ?? row.created_at)!,
      href: `/tasks/${row.id}`,
    })),
    ...memos.rows.map((row) => ({
      id: `memo-${row.id}`,
      kind: row.status === "stored" ? "stored" : "created",
      title: truncate(String(row.memo_text ?? ""), 64),
      channel: channelPayload({
        id: row.channel_id, name: row.channel_name, slug: row.channel_slug, color: row.channel_color,
      }),
      created_at: iso(row.created_at)!,
      href: `/memos/${row.id}`,
    })),
    ...suggestions.rows.map((row) => ({
      id: `suggestion-${row.id}`,
      kind: "ai_sugg",
      title: `メモ #${row.memo_id} を #${row.channel_name} に提案`,
      channel: channelPayload({
        id: row.channel_id, name: row.channel_name, slug: row.channel_slug, color: row.channel_color,
      }),
      created_at: iso(row.created_at)!,
      href: "/inbox",
    })),
  ];

  return events
    .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())
    .slice(0, 5);
}

async function heatmap(client: PoolClient, userId: string, now: Date) {
  const today = calendarDateKey(now);
  const startKey = shiftCalendarDate(today, -(HEATMAP_DAYS - 1));
  const startUtc = calendarDayStartUtc(startKey);

  const [judgments, delegations, memos] = await Promise.all([
    client.query(
      `SELECT ${tokyoDateSql("approved_at")}::text AS day, COUNT(*)::int AS count
       FROM tasks
       WHERE user_id = $1::bigint AND status = 'approved'
         AND approved_at >= $2 AND approved_at <= $3
       GROUP BY 1`,
      [userId, startUtc.toISOString(), now.toISOString()],
    ),
    client.query(
      `SELECT ${tokyoDateSql("created_at")}::text AS day, COUNT(*)::int AS count
       FROM tasks
       WHERE user_id = $1::bigint AND created_at >= $2 AND created_at <= $3
       GROUP BY 1`,
      [userId, startUtc.toISOString(), now.toISOString()],
    ),
    client.query(
      `SELECT ${tokyoDateSql("created_at")}::text AS day, COUNT(*)::int AS count
       FROM memos
       WHERE user_id = $1::bigint AND status = 'stored'
         AND created_at >= $2 AND created_at <= $3
       GROUP BY 1`,
      [userId, startUtc.toISOString(), now.toISOString()],
    ),
  ]);

  const toMap = (rows: Array<{ day: unknown; count: unknown }>) =>
    new Map(
      rows
        .map((row) => [calendarDayKeyFromRow(row.day), Number(row.count)] as const)
        .filter(([day]) => day.length > 0),
    );
  const judgmentMap = toMap(judgments.rows);
  const delegationMap = toMap(delegations.rows);
  const memoMap = toMap(memos.rows);

  const cells = [];
  for (let offset = 0; offset < HEATMAP_DAYS; offset += 1) {
    const key = shiftCalendarDate(startKey, offset);
    cells.push({
      date: key,
      judgment_count: judgmentMap.get(key) ?? 0,
      delegation_count: delegationMap.get(key) ?? 0,
      memo_count: memoMap.get(key) ?? 0,
    });
  }
  return cells;
}

async function channelDistribution(client: PoolClient, userId: string, range: ReturnType<typeof resolveRange>) {
  const channels = await client.query(
    `SELECT id, name, slug, color FROM channels
     WHERE user_id = $1::bigint
     ORDER BY position ASC, created_at ASC`,
    [userId],
  );

  const rangeClause = range.allTime ? "TRUE" : "m.created_at BETWEEN $3 AND $4";
  const rows = [];
  for (const channel of channels.rows) {
    const values: unknown[] = [userId, channel.id];
    if (!range.allTime) values.push(range.startedAt.toISOString(), range.endedAt.toISOString());
    const memoIds = await client.query(
      `SELECT DISTINCT mc.memo_id
       FROM memo_channels mc
       JOIN memos m ON m.id = mc.memo_id
       WHERE m.user_id = $1::bigint
         AND mc.channel_id = $2::bigint
         AND mc.source IN ('user', 'ai_approved')
         AND ${rangeClause}`,
      values,
    );
    const ids = memoIds.rows.map((row) => String(row.memo_id));
    let taskCount = 0;
    let approvedCount = 0;
    if (ids.length > 0) {
      const tasks = await client.query(
        `SELECT COUNT(*)::int AS task_count,
                COUNT(*) FILTER (WHERE status = 'approved')::int AS approved_count
         FROM tasks
         WHERE user_id = $1::bigint AND source_memo_id = ANY($2::bigint[])`,
        [userId, ids],
      );
      taskCount = Number(tasks.rows[0]?.task_count ?? 0);
      approvedCount = Number(tasks.rows[0]?.approved_count ?? 0);
    }
    const memoCount = ids.length;
    rows.push({
      id: channel.id,
      name: channel.name,
      slug: channel.slug,
      color: channel.color,
      memo_count: memoCount,
      task_count: taskCount,
      approved_count: approvedCount,
      total_events: memoCount + taskCount,
    });
  }

  const uncategorizedValues: unknown[] = [userId];
  const uncategorizedRange = range.allTime ? "TRUE" : "m.created_at BETWEEN $2 AND $3";
  if (!range.allTime) uncategorizedValues.push(range.startedAt.toISOString(), range.endedAt.toISOString());
  const uncategorized = await client.query(
    `SELECT COUNT(*)::int AS count
     FROM memos m
     LEFT JOIN memo_channels mc ON mc.memo_id = m.id
     WHERE m.user_id = $1::bigint
       AND mc.id IS NULL
       AND ${uncategorizedRange}`,
    uncategorizedValues,
  );
  const uncategorizedCount = Number(uncategorized.rows[0]?.count ?? 0);
  if (uncategorizedCount > 0) {
    rows.push({
      id: null,
      name: "uncategorized",
      slug: null,
      color: "slate",
      memo_count: uncategorizedCount,
      task_count: 0,
      approved_count: 0,
      total_events: uncategorizedCount,
    });
  }

  const total = rows.reduce((sum, row) => sum + row.total_events, 0);
  return rows
    .sort((a, b) => b.total_events - a.total_events)
    .map((row) => ({
      ...row,
      percentage: total === 0 ? 0 : Math.round((row.total_events / total) * 100),
    }));
}

export async function queryMeFull(
  client: PoolClient,
  userId: string,
  rangeParam?: string | null,
  now = new Date(),
) {
  const row = await loadUserRow(client, userId);
  if (!row) return null;

  const range = resolveRange(rangeParam);
  const [instrumentPayload, streakValue, pinned, flights, heat, distribution] = await Promise.all([
    instruments(client, userId, range),
    streak(client, userId, now),
    pinnedChannels(client, userId),
    recentFlights(client, userId, range),
    heatmap(client, userId, now),
    channelDistribution(client, userId, range),
  ]);

  const judgments = instrumentPayload.judgments.value;
  const delegated = instrumentPayload.delegated.value;
  const total = judgments + delegated;

  return {
    user: serializeUser(row),
    range: range.value,
    instruments: instrumentPayload,
    streak: streakValue,
    pinned_channels: pinned,
    recent_flights: flights,
    ai_balance: {
      you: { value: judgments, percentage: total === 0 ? 0 : Math.round((judgments / total) * 100) },
      ai: { value: delegated, percentage: total === 0 ? 0 : Math.round((delegated / total) * 100) },
    },
    heatmap: heat,
    timeline: flights,
    channel_distribution: distribution,
  };
}
