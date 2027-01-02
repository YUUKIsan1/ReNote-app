import { nonCalendarMemoSql } from "./memos.ts";
import type { PoolClient, QueryResultRow } from "pg";

export class ChannelNotFoundError extends Error {}
export class ChannelForbiddenError extends Error {}
export class ChannelOrderError extends Error {}
export class ChannelValidationError extends Error {
  details: Record<string, string[]>;
  constructor(message: string, details: Record<string, string[]>) { super(message); this.details = details; }
}
export class ChannelMemberNotFoundError extends Error {}
export class ChannelOwnerRequiredError extends Error {}

const COLORS = new Set(["indigo", "emerald", "amber", "rose", "sky", "violet", "slate"]);
const VISIBILITIES = new Set(["invite_only", "open"]);

function normalizedInput(input: Record<string, unknown>, creating = false) {
  const details: Record<string, string[]> = {};
  const values: Record<string, unknown> = {};
  if (creating || Object.hasOwn(input, "name")) {
    const name = typeof input.name === "string" ? input.name.trim() : "";
    if (!name) details.name = ["can't be blank"];
    else if ([...name].length > 50) details.name = ["is too long (maximum is 50 characters)"];
    else values.name = name;
  }
  if (Object.hasOwn(input, "description")) {
    const description = typeof input.description === "string" ? input.description : "";
    if ([...description].length > 500) details.description = ["is too long (maximum is 500 characters)"];
    else values.description = description;
  }
  if (Object.hasOwn(input, "color")) {
    if (typeof input.color !== "string" || !COLORS.has(input.color)) details.color = ["is not included in the list"];
    else values.color = input.color;
  }
  if (Object.hasOwn(input, "visibility")) {
    if (typeof input.visibility !== "string" || !VISIBILITIES.has(input.visibility)) details.visibility = ["is not included in the list"];
    else values.visibility = input.visibility;
  }
  if (Object.hasOwn(input, "pinned")) values.pinned = Boolean(input.pinned);
  if (Object.hasOwn(input, "position")) {
    const position = input.position == null || input.position === "" ? Number.NaN : Number(input.position);
    if (!Number.isInteger(position) || position < 0) details.position = ["must be greater than or equal to 0"];
    else values.position = position;
  }
  if (Object.keys(details).length) throw new ChannelValidationError("Validation failed", details);
  return values;
}

function slugBase(name: string) {
  const slug = name.normalize("NFKD").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  return slug || "channel";
}

function iso(value: unknown): string {
  return value instanceof Date ? value.toISOString() : new Date(String(value)).toISOString();
}

function person(row: QueryResultRow) {
  const username = String(row.username ?? "");
  return {
    id: String(row.user_id), username, public_id: row.public_id, display_name: row.display_name,
    initials: [...username].slice(0, 2).join("").toUpperCase() || "U",
  };
}

function channelPayload(row: QueryResultRow, userId: string) {
  return {
    id: Number(row.id), name: row.name, slug: row.slug, description: row.description,
    color: row.color, visibility: row.visibility, pinned: row.pinned, position: row.position,
    memo_count: Number(row.memo_count), member_count: Number(row.member_count),
    current_user_role: String(row.user_id) === userId ? "owner" : "member",
    owner: person(row), created_at: iso(row.created_at), updated_at: iso(row.updated_at),
  };
}

// Hyperdrive does not invalidate SELECT caches on writes. The STABLE timestamp
// keeps lists current right after a visibility change, a join or a leave.
const CHANNEL_SELECT = `SELECT c.id, c.name, c.slug, c.description, c.color, c.visibility, c.pinned, c.position,
  c.user_id, c.created_at, c.updated_at, u.username, u.public_id, u.display_name, CURRENT_TIMESTAMP AS _read_at,
  (SELECT COUNT(*)::int FROM memo_channels mc JOIN memos m ON m.id=mc.memo_id
    WHERE ${nonCalendarMemoSql("m")} AND mc.channel_id = c.id AND mc.source IN ('user', 'ai_approved')) AS memo_count,
  (SELECT COUNT(*)::int FROM channel_memberships cm WHERE cm.channel_id = c.id) AS member_count
  FROM channels c JOIN users u ON u.id = c.user_id
  WHERE (c.user_id = $1::bigint OR EXISTS (
    SELECT 1 FROM channel_memberships access_cm
    WHERE access_cm.channel_id = c.id AND access_cm.user_id = $1::bigint
  ))`;

export async function queryChannels(client: PoolClient, userId: string, pinned: boolean) {
  const result = await client.query(`${CHANNEL_SELECT}
    AND ($2::boolean = FALSE OR c.pinned = TRUE)
    ORDER BY c.position, c.created_at`, [userId, pinned]);
  return { data: result.rows.map((row) => channelPayload(row, userId)) };
}

// Introductions only: members, notes and focus presence stay readable to members.
export async function queryOpenChannels(client: PoolClient, userId: string, options: { page: number; perPage: number }) {
  const joinable = `FROM channels c JOIN users u ON u.id = c.user_id
    WHERE c.visibility = 'open' AND c.user_id <> $1::bigint AND NOT EXISTS (
      SELECT 1 FROM channel_memberships cm WHERE cm.channel_id = c.id AND cm.user_id = $1::bigint
    )`;
  const count = await client.query(`SELECT COUNT(*)::int AS total, CURRENT_TIMESTAMP AS _read_at ${joinable}`, [userId]);
  const result = await client.query(`SELECT c.name, c.slug, c.description, c.color,
    COALESCE(NULLIF(u.display_name, ''), u.username) AS owner_name, CURRENT_TIMESTAMP AS _read_at,
    (SELECT COUNT(*)::int FROM channel_memberships cm WHERE cm.channel_id = c.id) AS member_count
    ${joinable} ORDER BY c.created_at DESC, c.id DESC LIMIT $3 OFFSET $2`,
  [userId, (options.page - 1) * options.perPage, options.perPage]);
  return {
    data: result.rows.map((row) => ({
      name: row.name, slug: row.slug, description: row.description, color: row.color,
      owner_name: row.owner_name, member_count: Number(row.member_count),
    })),
    meta: { total: Number(count.rows[0]?.total ?? 0), page: options.page, per_page: options.perPage },
  };
}

export async function joinOpenChannel(client: PoolClient, userId: string, slug: string) {
  await client.query("BEGIN");
  try {
    // The row lock serializes joins with the owner switching back to invite-only.
    const channel = (await client.query(`SELECT id, slug, name, user_id FROM channels
      WHERE slug = $1 AND visibility = 'open' FOR UPDATE`, [slug])).rows[0];
    if (!channel) throw new ChannelNotFoundError(slug);
    const joined = String(channel.user_id) === userId ? [] : (await client.query(`INSERT INTO channel_memberships
      (channel_id, user_id, role, created_at, updated_at)
      VALUES ($1::bigint, $2::bigint, 'member', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
      ON CONFLICT (channel_id, user_id) DO NOTHING RETURNING id`, [channel.id, userId])).rows;
    await client.query("COMMIT");
    return { channel: { slug: channel.slug, name: channel.name }, already_member: joined.length === 0 };
  } catch (error) { await client.query("ROLLBACK"); throw error; }
}

export async function leaveChannel(client: PoolClient, userId: string, slug: string) {
  const channel = await accessibleChannel(client, userId, slug);
  if (String(channel.user_id) === userId) throw new ChannelOwnerRequiredError();
  await client.query("DELETE FROM channel_memberships WHERE channel_id = $1::bigint AND user_id = $2::bigint", [channel.id, userId]);
}

async function accessibleChannel(client: PoolClient, userId: string, slug: string) {
  const result = await client.query(`${CHANNEL_SELECT} AND c.slug = $2 LIMIT 1`, [userId, slug]);
  if (!result.rows[0]) throw new ChannelNotFoundError(slug);
  return result.rows[0];
}

function membershipPayload(row: QueryResultRow) {
  return { id: Number(row.id), role: row.role, user: person(row) };
}

export async function queryChannelMembers(client: PoolClient, userId: string, slug: string) {
  const channel = await accessibleChannel(client, userId, slug);
  const result = await client.query(`SELECT cm.id, cm.role, u.id AS user_id, u.username, u.public_id, u.display_name
    FROM channel_memberships cm JOIN users u ON u.id = cm.user_id
    WHERE cm.channel_id = $1::bigint ORDER BY cm.created_at`, [channel.id]);
  return { data: result.rows.map(membershipPayload) };
}

export async function addChannelMember(
  client: PoolClient, userId: string, slug: string, input: { publicId?: string; username?: string },
) {
  const channel = await ownedChannel(client, userId, slug);
  const publicId = input.publicId?.trim().toLowerCase();
  const username = input.username?.trim().replace(/^@/, "").toLowerCase();
  if (!publicId && !username) throw new ChannelMemberNotFoundError();
  const found = publicId
    ? await client.query("SELECT id FROM users WHERE public_id = $1", [publicId])
    : await client.query("SELECT id FROM users WHERE lower(username) = $1", [username]);
  if (!found.rows[0]) throw new ChannelMemberNotFoundError();
  const result = await client.query(`INSERT INTO channel_memberships (channel_id, user_id, role, created_at, updated_at)
    VALUES ($1::bigint, $2::bigint, 'member', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
    ON CONFLICT (channel_id, user_id) DO NOTHING
    RETURNING id`, [channel.id, found.rows[0].id]);
  const membershipId = result.rows[0]?.id ?? (await client.query(
    "SELECT id FROM channel_memberships WHERE channel_id = $1::bigint AND user_id = $2::bigint",
    [channel.id, found.rows[0].id],
  )).rows[0].id;
  const membership = await client.query(`SELECT cm.id, cm.role, u.id AS user_id, u.username, u.public_id, u.display_name
    FROM channel_memberships cm JOIN users u ON u.id = cm.user_id WHERE cm.id = $1::bigint`, [membershipId]);
  return { data: membershipPayload(membership.rows[0]) };
}

export async function removeChannelMember(client: PoolClient, userId: string, slug: string, memberUserId: string) {
  const channel = await ownedChannel(client, userId, slug);
  const membership = await client.query(
    "SELECT id, role FROM channel_memberships WHERE channel_id = $1::bigint AND user_id = $2::bigint",
    [channel.id, memberUserId],
  );
  if (!membership.rows[0]) throw new ChannelMemberNotFoundError();
  if (membership.rows[0].role === "owner") throw new ChannelOwnerRequiredError();
  await client.query("DELETE FROM channel_memberships WHERE id = $1::bigint", [membership.rows[0].id]);
}

export async function queryChannel(client: PoolClient, userId: string, slug: string) {
  return { data: channelPayload(await accessibleChannel(client, userId, slug), userId) };
}

// Use identical visibility criteria for the timeline and its hide action.
const VISIBLE_FOCUS_LOG = `f.channel_id = $1::bigint AND f.status = 'completed'
  AND f.duration_seconds >= f.planned_seconds AND NOT f.channel_log_hidden
  AND EXISTS (SELECT 1 FROM channels c WHERE c.id = f.channel_id
    AND (c.user_id = f.user_id OR EXISTS (
      SELECT 1 FROM channel_memberships cm WHERE cm.channel_id = c.id AND cm.user_id = f.user_id
    ))
    AND (c.user_id = $2::bigint OR EXISTS (
      SELECT 1 FROM channel_memberships viewer WHERE viewer.channel_id = c.id AND viewer.user_id = $2::bigint
    )))`;

export async function queryChannelFocusLogs(client: PoolClient, userId: string, slug: string) {
  const channel = await accessibleChannel(client, userId, slug);
  const result = await client.query(`SELECT f.id, f.intention, f.completion_note, f.duration_seconds,
    f.planned_seconds, f.ended_at, f.user_id = $2::bigint AS can_delete, u.username, u.display_name,
    CURRENT_TIMESTAMP AS _read_at
    FROM focus_sessions f JOIN users u ON u.id = f.user_id
    WHERE ${VISIBLE_FOCUS_LOG} ORDER BY f.ended_at DESC, f.id DESC LIMIT 50`, [channel.id, userId]);
  return { data: result.rows.map((row) => ({
    id: String(row.id), user: { display_name: row.display_name || row.username, initials: person(row).initials },
    intention: row.intention, completion_note: row.completion_note,
    duration_seconds: row.duration_seconds, planned_seconds: row.planned_seconds,
    ended_at: iso(row.ended_at), can_delete: row.can_delete,
  })) };
}

export async function hideChannelFocusLog(client: PoolClient, userId: string, slug: string, id: string) {
  const channel = await accessibleChannel(client, userId, slug);
  if (!/^\d{1,19}$/.test(id) || BigInt(id) > 9223372036854775807n) throw new ChannelNotFoundError(slug);
  const result = await client.query(`UPDATE focus_sessions f SET channel_log_hidden = true
    WHERE f.id = $3::bigint AND f.user_id = $2::bigint AND ${VISIBLE_FOCUS_LOG}`, [channel.id, userId, id]);
  if (!result.rowCount) throw new ChannelNotFoundError(slug);
}

export async function queryChannelMemos(
  client: PoolClient, userId: string, slug: string, options: { page: number; perPage: number },
) {
  const channel = await accessibleChannel(client, userId, slug);
  const count = await client.query(`SELECT COUNT(*)::int AS total FROM memo_channels mc JOIN memos m ON m.id=mc.memo_id
    WHERE ${nonCalendarMemoSql("m")} AND channel_id = $1::bigint AND source IN ('user', 'ai_approved')`, [channel.id]);
  const result = await client.query(`SELECT m.id, m.memo_text, m.status, m.created_at, m.ai_suggestion,
    m.user_id, u.username, u.public_id, u.display_name, p.name AS project_name,
    (m.user_id = $1::bigint OR EXISTS (
      SELECT 1 FROM memo_shares ms WHERE ms.memo_id = m.id AND ms.user_id = $1::bigint
    )) AS personally_visible
    FROM memos m
    JOIN memo_channels mc ON mc.memo_id = m.id
    JOIN users u ON u.id = m.user_id
    LEFT JOIN projects p ON p.id = m.project_id
    WHERE ${nonCalendarMemoSql("m")} AND mc.channel_id = $2::bigint AND mc.source IN ('user', 'ai_approved')
    ORDER BY m.created_at DESC
    LIMIT $4 OFFSET $3`, [userId, channel.id, (options.page - 1) * options.perPage, options.perPage]);
  const summary = { id: Number(channel.id), name: channel.name, slug: channel.slug, color: channel.color };
  return {
    data: result.rows.map((row) => {
      const privateDetails = row.personally_visible === true;
      return {
        id: String(row.id), memo_text: row.memo_text, status: row.status, created_at: iso(row.created_at),
        project_name: privateDetails ? row.project_name : null,
        ai_suggestion: privateDetails && row.ai_suggestion && Object.keys(row.ai_suggestion).length ? row.ai_suggestion : null,
        is_shared: String(row.user_id) !== userId, can_comment: privateDetails,
        owner: person(row), channels: [summary],
      };
    }),
    meta: { total: Number(count.rows[0]?.total ?? 0), page: options.page, per_page: options.perPage },
  };
}

export async function createChannel(client: PoolClient, userId: string, input: Record<string, unknown>) {
  const values = normalizedInput(input, true);
  await client.query("BEGIN");
  try {
    await client.query("SELECT id FROM users WHERE id = $1::bigint FOR UPDATE", [userId]);
    const position = values.position ?? Number((await client.query(
      "SELECT COALESCE(MAX(position), 0)::int + 1 AS position FROM channels WHERE user_id = $1::bigint",
      [userId],
    )).rows[0]?.position ?? 1);
    const base = slugBase(String(values.name));
    let slug = base;
    for (let suffix = 2; (await client.query("SELECT 1 FROM channels WHERE slug = $1", [slug])).rows[0]; suffix += 1) slug = `${base}-${suffix}`;
    const inserted = await client.query(`INSERT INTO channels
      (user_id, name, slug, description, color, pinned, position, visibility, created_at, updated_at)
      VALUES ($1::bigint, $2, $3, $4, $5, $6, $7, $8, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP) RETURNING id`,
    [userId, values.name, slug, values.description ?? "", values.color ?? "indigo", values.pinned ?? false, position, values.visibility ?? "invite_only"]);
    await client.query(`INSERT INTO channel_memberships (channel_id, user_id, role, created_at, updated_at)
      VALUES ($1::bigint, $2::bigint, 'owner', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`, [inserted.rows[0].id, userId]);
    const payload = await queryChannel(client, userId, slug);
    await client.query("COMMIT");
    return payload;
  } catch (error) { await client.query("ROLLBACK"); throw error; }
}

async function ownedChannel(client: PoolClient, userId: string, slug: string) {
  const result = await client.query("SELECT id FROM channels WHERE slug = $1 AND user_id = $2::bigint", [slug, userId]);
  if (!result.rows[0]) {
    const visible = await client.query(`SELECT 1 FROM channels c WHERE c.slug = $1 AND EXISTS
      (SELECT 1 FROM channel_memberships cm WHERE cm.channel_id = c.id AND cm.user_id = $2::bigint)`, [slug, userId]);
    if (visible.rows[0]) throw new ChannelForbiddenError();
    throw new ChannelNotFoundError(slug);
  }
  return result.rows[0];
}

export async function updateChannel(client: PoolClient, userId: string, slug: string, input: Record<string, unknown>) {
  const values = normalizedInput(input);
  await ownedChannel(client, userId, slug);
  const fields = ["name", "description", "color", "visibility", "pinned", "position"].filter((key) => Object.hasOwn(values, key));
  if (fields.length) await client.query(`UPDATE channels SET ${fields.map((key, index) => `${key} = $${index + 3}`).join(", ")}, updated_at = CURRENT_TIMESTAMP
    WHERE slug = $1 AND user_id = $2::bigint`, [slug, userId, ...fields.map((key) => values[key])]);
  return queryChannel(client, userId, slug);
}

export async function pinChannel(client: PoolClient, userId: string, slug: string, pinned: boolean) {
  await ownedChannel(client, userId, slug);
  await client.query("UPDATE channels SET pinned = $3, updated_at = CURRENT_TIMESTAMP WHERE slug = $1 AND user_id = $2::bigint", [slug, userId, pinned]);
  return queryChannel(client, userId, slug);
}

export async function reorderChannels(client: PoolClient, userId: string, slugs: unknown) {
  if (!Array.isArray(slugs) || slugs.some((slug) => typeof slug !== "string")) throw new ChannelOrderError();
  const unique = [...new Set(slugs)];
  const owned = await client.query("SELECT slug FROM channels WHERE user_id = $1::bigint AND slug = ANY($2::text[])", [userId, unique]);
  if (owned.rows.length !== unique.length) throw new ChannelOrderError();
  await client.query("BEGIN");
  try {
    for (const [position, slug] of slugs.entries()) await client.query(
      "UPDATE channels SET position = $3, updated_at = CURRENT_TIMESTAMP WHERE user_id = $1::bigint AND slug = $2",
      [userId, slug, position],
    );
    await client.query("COMMIT");
    return queryChannels(client, userId, false);
  } catch (error) { await client.query("ROLLBACK"); throw error; }
}

export async function deleteChannel(client: PoolClient, userId: string, slug: string) {
  const channel = await ownedChannel(client, userId, slug);
  await client.query("BEGIN");
  try {
    await client.query("UPDATE focus_sessions SET channel_id = NULL, updated_at = CURRENT_TIMESTAMP WHERE channel_id = $1::bigint", [channel.id]);
    for (const table of ["channel_invites", "channel_suggestion_rejections", "memo_channels", "channel_memberships"]) {
      await client.query(`DELETE FROM ${table} WHERE channel_id = $1::bigint`, [channel.id]);
    }
    await client.query("DELETE FROM channels WHERE id = $1::bigint AND user_id = $2::bigint", [channel.id, userId]);
    await client.query("COMMIT");
  } catch (error) { await client.query("ROLLBACK"); throw error; }
}
