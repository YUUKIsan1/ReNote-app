import type { PoolClient, QueryResultRow } from "pg";

const PUBLIC_ID_PATTERN = /^rn_[a-z0-9]{10}$/;
const EMAIL_PATTERN = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, "\\$&");
}

function person(row: QueryResultRow) {
  const username = String(row.username ?? "");
  return {
    id: String(row.id), username, public_id: row.public_id, display_name: row.display_name,
    initials: [...username].slice(0, 2).join("").toUpperCase() || "U",
  };
}

export async function queryPeopleSearch(client: PoolClient, userId: string, raw: string | undefined) {
  const rawQuery = String(raw ?? "").trim();
  if ([...rawQuery].length < 2 || EMAIL_PATTERN.test(rawQuery)) return { results: [] };

  const query = rawQuery.startsWith("@") ? rawQuery.slice(1).trim() : rawQuery;
  if ([...query].length < 2) return { results: [] };

  const normalized = query.toLowerCase();
  const values: unknown[] = [userId, `${escapeLike(normalized)}%`];
  let condition = `LOWER(username) LIKE $2 ESCAPE '\\'`;
  if (PUBLIC_ID_PATTERN.test(normalized)) {
    values.push(normalized);
    condition = `(${condition} OR public_id = $3)`;
  }
  const result = await client.query(`SELECT id::text, username, public_id, display_name
    FROM users WHERE id <> $1::bigint AND ${condition}
    ORDER BY LOWER(username) ASC LIMIT 20`, values);
  return { results: result.rows.map(person) };
}
