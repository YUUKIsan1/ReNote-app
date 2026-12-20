import type { PoolClient, QueryResultRow } from "pg";
import { ChannelNotFoundError } from "./channels.ts";

const BASE58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const TOKEN_LENGTH = 24;

export function generateChannelInviteToken(): string {
  const chars: string[] = [];
  while (chars.length < TOKEN_LENGTH) {
    const bytes = new Uint8Array(TOKEN_LENGTH);
    crypto.getRandomValues(bytes);
    for (const byte of bytes) {
      if (byte >= 232) continue;
      chars.push(BASE58[byte % 58]!);
      if (chars.length === TOKEN_LENGTH) break;
    }
  }
  return chars.join("");
}

export class ChannelInviteForbiddenError extends Error {
  constructor() { super("招待リンクを管理できるのはオーナーだけです"); }
}

export class ChannelInviteNotFoundError extends Error {
  constructor(token: string) {
    super(`Couldn't find ChannelInvite with [WHERE \"channel_invites\".\"token\" = '${token}']`);
  }
}

function iso(value: unknown): string {
  return (value instanceof Date ? value : new Date(String(value))).toISOString().replace(/\.\d{3}Z$/, "Z");
}

function invitePayload(row: QueryResultRow | undefined) {
  return row ? { token: row.token, created_at: iso(row.created_at) } : null;
}

function isUniqueViolation(error: unknown): boolean {
  return Boolean(error && typeof error === "object" && "code" in error && (error as { code?: string }).code === "23505");
}

async function ownedChannel(client: PoolClient, userId: string, slug: string, lock = false) {
  const result = await client.query(`SELECT c.id, c.user_id FROM channels c
    WHERE c.slug = $2 AND (c.user_id = $1::bigint OR EXISTS (
      SELECT 1 FROM channel_memberships cm WHERE cm.channel_id = c.id AND cm.user_id = $1::bigint
    )) LIMIT 1${lock ? " FOR UPDATE OF c" : ""}`, [userId, slug]);
  const channel = result.rows[0];
  if (!channel) throw new ChannelNotFoundError(slug);
  if (String(channel.user_id) !== userId) throw new ChannelInviteForbiddenError();
  return channel;
}

async function latestInvite(client: PoolClient, channelId: string) {
  const result = await client.query(`SELECT token, created_at FROM channel_invites
    WHERE channel_id = $1::bigint ORDER BY created_at DESC LIMIT 1`, [channelId]);
  return result.rows[0];
}

async function insertInvite(client: PoolClient, channelId: string, userId: string) {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const token = generateChannelInviteToken();
    try {
      const result = await client.query(`INSERT INTO channel_invites
        (channel_id, created_by_id, token, created_at, updated_at)
        VALUES ($1::bigint, $2::bigint, $3, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
        RETURNING token, created_at`, [channelId, userId, token]);
      return result.rows[0];
    } catch (error) {
      if (isUniqueViolation(error) && attempt < 7) continue;
      throw error;
    }
  }
  throw new Error("Failed to generate a unique channel invite token");
}

export async function getChannelInvite(client: PoolClient, userId: string, slug: string) {
  const channel = await ownedChannel(client, userId, slug);
  return { invite: invitePayload(await latestInvite(client, channel.id)) };
}

export async function createChannelInvite(client: PoolClient, userId: string, slug: string) {
  await client.query("BEGIN");
  try {
    const channel = await ownedChannel(client, userId, slug, true);
    const invite = await latestInvite(client, channel.id) ?? await insertInvite(client, channel.id, userId);
    await client.query("COMMIT");
    return { invite: invitePayload(invite) };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

export async function deleteChannelInvite(client: PoolClient, userId: string, slug: string) {
  await client.query("BEGIN");
  try {
    const channel = await ownedChannel(client, userId, slug, true);
    await client.query("DELETE FROM channel_invites WHERE channel_id = $1::bigint", [channel.id]);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

export async function getChannelInvitePreview(client: PoolClient, token: string) {
  const result = await client.query(`SELECT i.token, c.slug, c.name, c.description,
      COALESCE(NULLIF(u.display_name, ''), u.username) AS owner_name
    FROM channel_invites i JOIN channels c ON c.id = i.channel_id
    JOIN users u ON u.id = i.created_by_id WHERE i.token = $1 LIMIT 1`, [token]);
  const row = result.rows[0];
  if (!row) throw new ChannelInviteNotFoundError(token);
  return { invite: { token: row.token, channel: {
    slug: row.slug, name: row.name, description: row.description, owner_name: row.owner_name,
  } } };
}

export async function joinChannelInvite(client: PoolClient, userId: string, token: string) {
  await client.query("BEGIN");
  try {
    const result = await client.query(`SELECT c.id AS channel_id, c.slug, c.name
      FROM channel_invites i JOIN channels c ON c.id = i.channel_id
      WHERE i.token = $1 LIMIT 1 FOR UPDATE OF c`, [token]);
    const channel = result.rows[0];
    if (!channel) throw new ChannelInviteNotFoundError(token);
    const membership = await client.query(`INSERT INTO channel_memberships
      (channel_id, user_id, role, created_at, updated_at)
      VALUES ($1::bigint, $2::bigint, 'member', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
      ON CONFLICT (channel_id, user_id) DO NOTHING RETURNING id`, [channel.channel_id, userId]);
    await client.query("COMMIT");
    return { channel: { slug: channel.slug, name: channel.name }, already_member: membership.rows.length === 0 };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}
