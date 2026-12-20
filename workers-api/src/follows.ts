import type { PoolClient, QueryResultRow } from "pg";

export class FollowPeerNotFoundError extends Error {}
export class FollowNotFoundError extends Error {}
export class SelfFollowError extends Error {}
const PUBLIC_ID = /^rn_[a-z0-9]{10}$/;
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

function person(row: QueryResultRow, includeId = true) {
  const username = String(row.username ?? "");
  const value: Record<string, unknown> = {
    username, public_id: row.public_id, initials: [...username].slice(0, 2).join("").toUpperCase() || "U",
  };
  if (includeId) value.id = String(row.id);
  return value;
}
function escapeLike(value: string) { return value.replace(/[\\%_]/g, "\\$&"); }

export async function queryFollowNetwork(client: PoolClient, userId: string, kind: "following" | "followers") {
  const join = kind === "following" ? "f.followee_id = u.id" : "f.follower_id = u.id";
  const owner = kind === "following" ? "f.follower_id" : "f.followee_id";
  const rows = await client.query(`SELECT u.id::text, u.username, u.public_id FROM follows f
    JOIN users u ON ${join} WHERE ${owner} = $1::bigint ORDER BY u.username ASC LIMIT 100`, [userId]);
  return { [kind]: rows.rows.map((row) => person(row)) };
}

export async function queryFollowRecommendations(client: PoolClient, userId: string) {
  const rows = await client.query(`SELECT u.username, u.public_id FROM users u
    WHERE u.id <> $1::bigint AND NOT EXISTS
      (SELECT 1 FROM follows f WHERE f.follower_id = $1::bigint AND f.followee_id = u.id)
    ORDER BY u.created_at DESC, u.id DESC LIMIT 6`, [userId]);
  return { recommendations: rows.rows.map((row) => person(row, false)) };
}

export async function queryFollowSearch(client: PoolClient, userId: string, raw?: string) {
  const rawQuery = String(raw ?? "").trim();
  if ([...rawQuery].length < 2 || EMAIL.test(rawQuery)) return { results: [] };
  const query = rawQuery.startsWith("@") ? rawQuery.slice(1).trim() : rawQuery;
  if ([...query].length < 2) return { results: [] };
  const normalized = query.toLowerCase();
  const values: unknown[] = [userId, `${escapeLike(normalized)}%`];
  let match = `LOWER(u.username) LIKE $2 ESCAPE '\\'`;
  if (PUBLIC_ID.test(normalized)) { values.push(normalized); match = `(${match} OR u.public_id = $3)`; }
  const rows = await client.query(`SELECT u.username, u.public_id FROM users u
    WHERE u.id <> $1::bigint AND ${match} AND NOT EXISTS
      (SELECT 1 FROM follows f WHERE f.follower_id = $1::bigint AND f.followee_id = u.id)
    ORDER BY u.created_at ASC LIMIT 20`, values);
  return { results: rows.rows.map((row) => person(row, false)) };
}

function normalizeUsername(value?: string) {
  return String(value ?? "").toLowerCase().replace(/[^a-z0-9_]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 32);
}

export async function queryFollowRelation(client: PoolClient, userId: string, raw?: string) {
  const peerResult = await client.query("SELECT id::text, username, public_id FROM users WHERE username = $1 LIMIT 1", [normalizeUsername(raw)]);
  const peer = peerResult.rows[0];
  if (!peer) throw new FollowPeerNotFoundError();
  if (String(peer.id) === userId) return { relation: { status: "self" } };
  const follow = await client.query("SELECT 1 FROM follows WHERE follower_id = $1::bigint AND followee_id = $2::bigint LIMIT 1", [userId, peer.id]);
  return { relation: {
    status: follow.rows[0] ? "following" : "none", followee_id: String(peer.id), peer: person(peer, false),
  } };
}

export async function createFollow(client: PoolClient, userId: string, input: Record<string, unknown>) {
  const nested = input.follow && typeof input.follow === "object" ? input.follow as Record<string, unknown> : {};
  const publicId = String(input.public_id ?? nested.public_id ?? "").trim().toLowerCase();
  const username = normalizeUsername(String(input.username ?? nested.username ?? ""));
  if (!publicId && !username) throw new FollowNotFoundError();
  const peer = await client.query(`SELECT id::text, username, public_id FROM users
    WHERE ${publicId ? "public_id = $1" : "username = $1"} LIMIT 1`, [publicId || username]);
  const followee = peer.rows[0];
  if (!followee) throw new FollowNotFoundError();
  if (String(followee.id) === userId) throw new SelfFollowError();
  const inserted = await client.query(`INSERT INTO follows (follower_id, followee_id, created_at, updated_at)
    VALUES ($1::bigint, $2::bigint, NOW(), NOW())
    ON CONFLICT (follower_id, followee_id) DO NOTHING
    RETURNING id::text, created_at`, [userId, followee.id]);
  const row = inserted.rows[0] ?? (await client.query(
    "SELECT id::text, created_at FROM follows WHERE follower_id = $1::bigint AND followee_id = $2::bigint LIMIT 1",
    [userId, followee.id],
  )).rows[0];
  if (!row) throw new FollowNotFoundError();
  return { follow: { id: row.id, created_at: new Date(row.created_at).toISOString(), user: person(followee) } };
}

export async function deleteFollow(client: PoolClient, userId: string, followeeId: string) {
  const result = await client.query("DELETE FROM follows WHERE follower_id = $1::bigint AND followee_id = $2::bigint RETURNING id", [userId, followeeId]);
  if (!result.rows[0]) throw new FollowNotFoundError();
}
