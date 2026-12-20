import type { PoolClient, QueryResultRow } from "pg";

export class PublicPostNotFoundError extends Error {}

type PublicPostListOptions = { page: number; perPage: number; postFormat?: string; q?: string; followingSubject?: string };

function iso(value: unknown): string {
  return (value instanceof Date ? value : new Date(String(value))).toISOString();
}
function author(row: QueryResultRow) {
  const username = String(row.username ?? "");
  return {
    display_name: row.display_name, username, public_id: row.public_id,
    initials: [...username].slice(0, 2).join("").toUpperCase() || "U",
  };
}

function compactExcerpt(value: unknown): string {
  const chars = [...String(value ?? "")];
  return chars.length > 160 ? `${chars.slice(0, 157).join("")}...` : chars.join("");
}

function card(row: QueryResultRow) {
  return {
    id: String(row.id), title: row.title, excerpt: compactExcerpt(row.excerpt), post_format: row.post_format,
    slide_url: row.slide_url, slug: row.slug, tags: Array.isArray(row.tags) ? row.tags : [],
    published_at: iso(row.published_at), author: author(row),
  };
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, "\\$&");
}

export async function queryPublicPosts(client: PoolClient, options: PublicPostListOptions) {
  const values: unknown[] = [];
  const conditions = ["d.publication_status = 'published'"];
  if (options.followingSubject) {
    values.push(options.followingSubject);
    conditions.push(`d.user_id IN (SELECT f.followee_id FROM follows f JOIN users viewer ON viewer.id = f.follower_id
      WHERE viewer.supabase_id = $${values.length}::uuid)`);
  }
  if (options.postFormat === "article" || options.postFormat === "slide") {
    values.push(options.postFormat);
    conditions.push(`d.post_format = $${values.length}`);
  }
  const query = options.q?.trim().replace(/^#+/, "").trim();
  if (query) {
    values.push(`%${escapeLike(query.toLowerCase())}%`);
    const slot = `$${values.length}`;
    conditions.push(`(LOWER(d.title) LIKE ${slot} ESCAPE '\\'
      OR LOWER(d.excerpt) LIKE ${slot} ESCAPE '\\'
      OR EXISTS (SELECT 1 FROM unnest(COALESCE(d.tags, ARRAY[]::text[])) AS tag WHERE LOWER(tag) LIKE ${slot} ESCAPE '\\'))`);
  }
  const where = conditions.join(" AND ");
  const total = Number((await client.query(`SELECT COUNT(*)::int AS total FROM documents d WHERE ${where}`, values)).rows[0]?.total ?? 0);
  const listValues = [...values, options.perPage, (options.page - 1) * options.perPage];
  const posts = await client.query(`SELECT d.id, d.title, d.excerpt, d.post_format, d.slide_url, d.slug,
    d.tags, d.published_at, u.display_name, u.username, u.public_id
    FROM documents d JOIN users u ON u.id = d.user_id WHERE ${where}
    ORDER BY d.published_at DESC, d.id DESC LIMIT $${listValues.length - 1} OFFSET $${listValues.length}`, listValues);
  return {
    posts: posts.rows.map(card),
    meta: { page: options.page, per_page: options.perPage, total, has_more: options.page * options.perPage < total },
  };
}

export async function queryPublicPost(client: PoolClient, slug: string) {
  const result = await client.query(`SELECT d.id, d.title, d.excerpt, d.post_format, d.slide_url, d.slug,
    d.tags, d.published_at, u.display_name, u.username, u.public_id
    FROM documents d JOIN users u ON u.id = d.user_id
    WHERE d.publication_status = 'published' AND d.slug = $1 LIMIT 1`, [slug]);
  const row = result.rows[0];
  if (!row) throw new PublicPostNotFoundError(slug);
  return { post: {
    id: String(row.id), title: row.title, body: row.excerpt, post_format: row.post_format, slide_url: row.slide_url,
    slug: row.slug, tags: Array.isArray(row.tags) ? row.tags : [], published_at: iso(row.published_at),
    author: author(row),
  } };
}
