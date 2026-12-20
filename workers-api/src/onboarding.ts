import type { PoolClient } from "pg";
import { castBoolean, isPublicUrl, normalizeUsername } from "./user-profile-validation.ts";

export class OnboardingValidationError extends Error {
  details: Record<string, string[]>;
  constructor(details: Record<string, string[]>) { super("Validation failed"); this.details = details; }
}

export async function queryOnboarding(client: PoolClient, userId: string) {
  const result = await client.query(`SELECT display_name, username, avatar_url, notifications_enabled,
    social_links, onboarding_completed_at FROM users WHERE id = $1::bigint LIMIT 1`, [userId]);
  const row = result.rows[0];
  const links = row.social_links && typeof row.social_links === "object" ? row.social_links : {};
  return { completed: row.onboarding_completed_at != null, user: {
    display_name: row.display_name, username: row.username, avatar_url: row.avatar_url,
    notifications_enabled: row.notifications_enabled,
    social_links: { x: String(links.x ?? ""), github: String(links.github ?? ""), website: String(links.website ?? "") },
  } };
}

export async function updateOnboarding(client: PoolClient, userId: string, input: Record<string, unknown>) {
  const nested = input.onboarding;
  if (!nested || typeof nested !== "object") throw new OnboardingValidationError({ onboarding: ["is required"] });
  const data = nested as Record<string, unknown>;
  const avatarUrl = String(data.avatar_url ?? "").trim();
  const displayName = String(data.display_name ?? "").trim();
  const username = normalizeUsername(data.username);
  const rawLinks = data.social_links && typeof data.social_links === "object" ? data.social_links as Record<string, unknown> : {};
  const socialLinks = Object.fromEntries(["x", "github", "website"].map((key) => [key, String(rawLinks[key] ?? "").trim()]));
  const details: Record<string, string[]> = {};
  if (!displayName) details.display_name = ["can't be blank"];
  if (!/^[a-z0-9_]{3,32}$/.test(username)) details.username = ["is invalid"];
  if (!isPublicUrl(avatarUrl)) details.avatar_url = ["は http または https のURLで入力してください"];
  const invalidLink = Object.entries(socialLinks).find(([, value]) => !isPublicUrl(value));
  if (invalidLink) details.social_links = [`の${invalidLink[0]}は http または https のURLで入力してください`];
  if (Object.keys(details).length) throw new OnboardingValidationError(details);
  const duplicate = await client.query("SELECT 1 FROM users WHERE LOWER(username) = $1 AND id <> $2::bigint LIMIT 1", [username, userId]);
  if (duplicate.rows[0]) throw new OnboardingValidationError({ username: ["has already been taken"] });
  await client.query("BEGIN");
  try {
    await client.query(`UPDATE users SET avatar_url = $2, display_name = $3, username = $4,
      notifications_enabled = $5, social_links = $6::jsonb, onboarding_completed_at = NOW(), updated_at = NOW()
      WHERE id = $1::bigint`, [userId, avatarUrl, displayName, username, castBoolean(data.notifications_enabled), JSON.stringify(socialLinks)]);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    if ((error as { code?: string }).code === "23505") throw new OnboardingValidationError({ username: ["has already been taken"] });
    throw error;
  }
  return queryOnboarding(client, userId);
}
