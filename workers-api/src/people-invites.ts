import type { PoolClient } from "pg";

export class PeopleInviteNotFoundError extends Error {}

export async function queryPeopleInvite(client: PoolClient, publicId: string) {
  const normalized = publicId.trim().toLowerCase();
  const result = await client.query(
    `SELECT public_id, username, display_name FROM users WHERE public_id = $1 LIMIT 1`,
    [normalized],
  );
  const row = result.rows[0];
  if (!row) throw new PeopleInviteNotFoundError(normalized);
  const username = String(row.username ?? "");
  return { invite: {
    public_id: row.public_id,
    username,
    display_name: row.display_name,
    initials: [...username].slice(0, 2).join("").toUpperCase() || "U",
  } };
}
