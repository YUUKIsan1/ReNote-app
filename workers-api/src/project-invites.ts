import type { PoolClient, QueryResultRow } from "pg";
import { ProjectNotFoundError } from "./projects.ts";

const BASE58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const TOKEN_LENGTH = 24;

export class ProjectInviteForbiddenError extends Error {
  constructor(message = "招待リンクを管理できるのはオーナーだけです") {
    super(message);
    this.name = "ProjectInviteForbiddenError";
  }
}

export class ProjectInviteNotFoundError extends Error {
  constructor(token: string) {
    super(`Couldn't find ProjectInvite with [WHERE "project_invites"."token" = '${token}']`);
    this.name = "ProjectInviteNotFoundError";
  }
}

export function generateProjectInviteToken(length = TOKEN_LENGTH): string {
  const chars: string[] = [];
  while (chars.length < length) {
    const bytes = new Uint8Array(length);
    crypto.getRandomValues(bytes);
    for (const byte of bytes) {
      if (byte >= 232) continue;
      chars.push(BASE58[byte % 58]!);
      if (chars.length === length) break;
    }
  }
  return chars.join("");
}

function iso(value: unknown): string {
  const date = value instanceof Date ? value : new Date(String(value));
  return date.toISOString().replace(/\.\d{3}Z$/, "Z");
}

function invitePayload(row: QueryResultRow | undefined) {
  if (!row) return null;
  return { token: row.token, created_at: iso(row.created_at) };
}

function isUniqueViolation(error: unknown): boolean {
  return Boolean(error && typeof error === "object" && "code" in error && (error as { code?: string }).code === "23505");
}

async function requireInviteOwner(
  client: PoolClient,
  userId: string,
  projectId: string,
  options: { forUpdate?: boolean } = {},
) {
  if (!/^\d+$/.test(projectId) || BigInt(projectId) <= 0n) throw new ProjectNotFoundError();
  const lock = options.forUpdate ? " FOR UPDATE OF p" : "";
  const result = await client.query(
    `SELECT p.id::text, p.user_id::text FROM projects p
     WHERE p.id = $2::bigint AND (
       p.user_id = $1::bigint OR EXISTS (
         SELECT 1 FROM project_memberships pm WHERE pm.project_id = p.id AND pm.user_id = $1::bigint
       )
     )
     LIMIT 1${lock}`,
    [userId, projectId],
  );
  if (!result.rows[0]) throw new ProjectNotFoundError();
  if (String(result.rows[0].user_id) !== userId) throw new ProjectInviteForbiddenError();
}

async function latestInvite(client: PoolClient, projectId: string) {
  const result = await client.query(
    `SELECT token, created_at FROM project_invites
     WHERE project_id = $1::bigint ORDER BY created_at DESC LIMIT 1`,
    [projectId],
  );
  return result.rows[0];
}

async function insertInvite(client: PoolClient, projectId: string, userId: string) {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const token = generateProjectInviteToken();
    try {
      const inserted = await client.query(
        `INSERT INTO project_invites (project_id, created_by_id, token, created_at, updated_at)
         VALUES ($1::bigint, $2::bigint, $3, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
         RETURNING token, created_at`,
        [projectId, userId, token],
      );
      return inserted.rows[0];
    } catch (error) {
      if (isUniqueViolation(error) && attempt < 7) continue;
      throw error;
    }
  }
  throw new Error("Failed to generate a unique project invite token");
}

export async function getProjectInvite(client: PoolClient, userId: string, projectId: string) {
  await requireInviteOwner(client, userId, projectId);
  return { invite: invitePayload(await latestInvite(client, projectId)) };
}

export async function createProjectInvite(client: PoolClient, userId: string, projectId: string) {
  await client.query("BEGIN");
  try {
    await requireInviteOwner(client, userId, projectId, { forUpdate: true });
    const invite = await latestInvite(client, projectId) ?? await insertInvite(client, projectId, userId);
    await client.query("COMMIT");
    return { invite: invitePayload(invite) };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

export async function deleteProjectInvite(client: PoolClient, userId: string, projectId: string) {
  await client.query("BEGIN");
  try {
    await requireInviteOwner(client, userId, projectId, { forUpdate: true });
    await client.query("DELETE FROM project_invites WHERE project_id = $1::bigint", [projectId]);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

export async function getProjectInvitePreview(client: PoolClient, token: string) {
  const result = await client.query(
    `SELECT i.token, p.id::text AS project_id, p.name AS project_name, p.description AS project_description,
            u.display_name AS owner_name
     FROM project_invites i
     JOIN projects p ON p.id = i.project_id
     JOIN users u ON u.id = i.created_by_id
     WHERE i.token = $1
     LIMIT 1`,
    [token],
  );
  const row = result.rows[0];
  if (!row) throw new ProjectInviteNotFoundError(token);
  return {
    invite: {
      token: row.token,
      project: {
        id: String(row.project_id),
        name: row.project_name,
        description: row.project_description,
        owner_name: row.owner_name,
      },
    },
  };
}

export async function joinProjectInvite(client: PoolClient, userId: string, token: string) {
  await client.query("BEGIN");
  try {
    const selected = await client.query(
      `SELECT p.id::text AS project_id, p.name AS project_name, p.user_id::text AS owner_id
       FROM project_invites i
       JOIN projects p ON p.id = i.project_id
       WHERE i.token = $1
       LIMIT 1
       FOR UPDATE OF p`,
      [token],
    );
    const project = selected.rows[0];
    if (!project) throw new ProjectInviteNotFoundError(token);

    const membership = await client.query(
      `SELECT EXISTS (
         SELECT 1 FROM project_memberships WHERE project_id = $1::bigint AND user_id = $2::bigint
       ) AS member`,
      [project.project_id, userId],
    );
    const alreadyMember = String(project.owner_id) === userId || Boolean(membership.rows[0]?.member);

    if (String(project.owner_id) !== userId) {
      await client.query(
        `INSERT INTO project_memberships (project_id, user_id, created_at, updated_at)
         VALUES ($1::bigint, $2::bigint, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
         ON CONFLICT (project_id, user_id) DO NOTHING`,
        [project.project_id, userId],
      );
    }

    await client.query("COMMIT");
    return {
      project: { id: String(project.project_id), name: project.project_name },
      already_member: alreadyMember,
    };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}
