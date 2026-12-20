import type { PoolClient, QueryResultRow } from "pg";

export class PublicProfileNotFoundError extends Error {}

function iso(value: unknown): string {
  return (value instanceof Date ? value : new Date(String(value))).toISOString();
}

function compactExcerpt(value: unknown): string {
  const chars = [...String(value ?? "")];
  return chars.length > 160 ? `${chars.slice(0, 157).join("")}...` : chars.join("");
}

function socialLinks(value: unknown) {
  const links = value && typeof value === "object" ? value as Record<string, unknown> : {};
  return { x: String(links.x ?? ""), github: String(links.github ?? ""), website: String(links.website ?? "") };
}

function post(row: QueryResultRow) {
  return {
    id: String(row.id), title: row.title, excerpt: compactExcerpt(row.excerpt), slug: row.slug,
    post_format: row.post_format, slide_url: row.slide_url,
    tags: Array.isArray(row.tags) ? row.tags : [], published_at: iso(row.published_at),
  };
}

export async function queryPublicProfile(client: PoolClient, username: string) {
  const result = await client.query(`SELECT u.id::text, u.display_name, u.username, u.public_id, u.bio,
    u.avatar_url, u.social_links,
    (SELECT COUNT(*)::int FROM follows f WHERE f.follower_id = u.id) AS following_count,
    (SELECT COUNT(*)::int FROM follows f WHERE f.followee_id = u.id) AS followers_count
    FROM users u WHERE LOWER(u.username) = $1 LIMIT 1`, [username.toLowerCase()]);
  const row = result.rows[0];
  if (!row) throw new PublicProfileNotFoundError(username);

  const posts = await client.query(`SELECT id, title, excerpt, slug, post_format, slide_url, tags, published_at
    FROM documents WHERE user_id = $1::bigint AND publication_status = 'published'
    ORDER BY published_at DESC`, [row.id]);
  const normalizedUsername = String(row.username ?? "");
  return {
    profile: {
      display_name: row.display_name, username: normalizedUsername, public_id: row.public_id,
      initials: [...normalizedUsername].slice(0, 2).join("").toUpperCase() || "U",
      bio: row.bio, avatar_url: row.avatar_url, social_links: socialLinks(row.social_links),
      following_count: Number(row.following_count), followers_count: Number(row.followers_count),
    },
    posts: posts.rows.map(post),
  };
}
