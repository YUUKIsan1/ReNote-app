import type { PoolClient, QueryResultRow } from "pg";
import { ProjectForbiddenError, ProjectNotFoundError } from "./projects.ts";

const CATEGORIES = new Set(["todo", "in_progress", "complete"]);
const COLORS = new Set(["gray", "blue", "purple", "green", "red", "yellow"]);
const CANONICAL: Record<string, string> = { todo: "pending", in_progress: "in_progress", complete: "approved" };

export class ProjectStatusOptionOrderError extends Error {
  constructor() { super("並び順に不正なステータスが含まれています"); this.name = "ProjectStatusOptionOrderError"; }
}
export class ProjectStatusOptionNotFoundError extends Error {
  constructor(id: string) { super(`Couldn't find ProjectStatusOption with 'id'=${id}`); this.name = "ProjectStatusOptionNotFoundError"; }
}
export class ProjectStatusOptionValidationError extends Error {
  details: Record<string, string[]>;
  constructor(message: string, details: Record<string, string[]>) {
    super(message); this.name = "ProjectStatusOptionValidationError"; this.details = details;
  }
}

export interface StatusOptionInput { name?: unknown; category?: unknown; color?: unknown; position?: unknown }

function payload(row: QueryResultRow) {
  return { id: String(row.id), key: row.key, name: row.name, category: row.category,
    color: row.color, position: row.position, canonical_status: row.canonical_status };
}

export async function listProjectStatusOptions(client: PoolClient, userId: string, projectId: string) {
  const project = await client.query(`SELECT p.user_id::text FROM projects p WHERE p.id = $2::bigint AND (
    p.user_id = $1::bigint OR EXISTS (SELECT 1 FROM project_memberships pm WHERE pm.project_id = p.id AND pm.user_id = $1::bigint)
  ) LIMIT 1`, [userId, projectId]);
  if (!project.rows[0]) throw new ProjectNotFoundError();
  if (project.rows[0].user_id !== userId) throw new ProjectForbiddenError("ステータスを管理できるのはプロジェクトオーナーだけです");
  const result = await client.query(`SELECT id::text, key, name, category, color, position, canonical_status
    FROM project_status_options WHERE project_id = $1::bigint ORDER BY position, id`, [projectId]);
  return { status_options: result.rows.map(payload) };
}

async function requireOwner(client: PoolClient, userId: string, projectId: string) {
  const result = await client.query(`SELECT p.id::text, p.user_id::text FROM projects p WHERE p.id = $2::bigint AND (
    p.user_id = $1::bigint OR EXISTS (SELECT 1 FROM project_memberships pm WHERE pm.project_id = p.id AND pm.user_id = $1::bigint)
  ) LIMIT 1 FOR UPDATE OF p`, [userId, projectId]);
  if (!result.rows[0]) throw new ProjectNotFoundError();
  if (String(result.rows[0].user_id) !== userId) {
    throw new ProjectForbiddenError("ステータスを管理できるのはプロジェクトオーナーだけです");
  }
}

function validate(input: { name: string; category: string; color: string; position: number }) {
  const details: Record<string, string[]> = {};
  if (!input.name.trim()) details.name = ["can't be blank"];
  if (!CATEGORIES.has(input.category)) details.category = ["is not included in the list"];
  if (!COLORS.has(input.color)) details.color = ["is not included in the list"];
  if (!Number.isInteger(input.position) || input.position < 0) details.position = ["must be greater than or equal to 0"];
  if (Object.keys(details).length) {
    const message = Object.entries(details).map(([key, values]) => `${key[0].toUpperCase()}${key.slice(1)} ${values[0]}`).join(", ");
    throw new ProjectStatusOptionValidationError(message, details);
  }
}

function baseKey(name: string) {
  return name.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
    .replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "") || "status";
}

export async function createProjectStatusOption(client: PoolClient, userId: string, projectId: string, raw: StatusOptionInput) {
  await client.query("BEGIN");
  try {
    await requireOwner(client, userId, projectId);
    const input = { name: String(raw.name ?? ""), category: String(raw.category ?? ""),
      color: String(raw.color ?? "gray"), position: Number(raw.position ?? 0) };
    validate(input);
    const base = baseKey(input.name); let key = base; let suffix = 2;
    while ((await client.query("SELECT EXISTS (SELECT 1 FROM project_status_options WHERE project_id = $1::bigint AND key = $2)", [projectId, key])).rows[0].exists) {
      key = `${base}_${suffix++}`;
    }
    const result = await client.query(`INSERT INTO project_status_options
      (project_id, key, name, category, color, canonical_status, position, created_at, updated_at)
      VALUES ($1::bigint, $2, $3, $4, $5, $6, $7, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
      RETURNING id::text, key, name, category, color, position, canonical_status`,
    [projectId, key, input.name, input.category, input.color, CANONICAL[input.category], input.position]);
    await client.query("COMMIT");
    return { status_option: payload(result.rows[0]) };
  } catch (error) { await client.query("ROLLBACK"); throw error; }
}

export async function updateProjectStatusOption(client: PoolClient, userId: string, projectId: string, optionId: string, raw: StatusOptionInput) {
  await client.query("BEGIN");
  try {
    await requireOwner(client, userId, projectId);
    const currentResult = await client.query(`SELECT id::text, key, name, category, color, position, canonical_status
      FROM project_status_options WHERE project_id = $1::bigint AND id = $2::bigint FOR UPDATE`, [projectId, optionId]);
    const current = currentResult.rows[0];
    if (!current) throw new ProjectStatusOptionNotFoundError(optionId);
    const has = (key: keyof StatusOptionInput) => Object.hasOwn(raw, key);
    const input = { name: has("name") ? String(raw.name ?? "") : current.name,
      category: has("category") ? String(raw.category ?? "") : current.category,
      color: has("color") ? String(raw.color ?? "") : current.color,
      position: has("position") ? Number(raw.position) : current.position };
    validate(input);
    const result = await client.query(`UPDATE project_status_options SET name = $2, category = $3, color = $4,
      position = $5, updated_at = CURRENT_TIMESTAMP WHERE id = $1::bigint
      RETURNING id::text, key, name, category, color, position, canonical_status`,
    [optionId, input.name, input.category, input.color, input.position]);
    await client.query("COMMIT");
    return { status_option: payload(result.rows[0]) };
  } catch (error) { await client.query("ROLLBACK"); throw error; }
}

export async function reorderProjectStatusOptions(client: PoolClient, userId: string, projectId: string, rawIds: unknown) {
  await client.query("BEGIN");
  try {
    await requireOwner(client, userId, projectId);
    const ids = Array.isArray(rawIds) ? rawIds.map((id) => String(Number(id))) : [];
    const options = await client.query(`SELECT id::text FROM project_status_options
      WHERE project_id = $1::bigint AND id = ANY($2::bigint[]) FOR UPDATE`, [projectId, ids]);
    if (options.rows.length !== ids.length) throw new ProjectStatusOptionOrderError();
    for (const [position, id] of ids.entries()) await client.query(
      "UPDATE project_status_options SET position = $2, updated_at = CURRENT_TIMESTAMP WHERE id = $1::bigint", [id, position]);
    const result = await client.query(`SELECT id::text, key, name, category, color, position, canonical_status
      FROM project_status_options WHERE project_id = $1::bigint ORDER BY position, id`, [projectId]);
    await client.query("COMMIT");
    return { status_options: result.rows.map(payload) };
  } catch (error) { await client.query("ROLLBACK"); throw error; }
}

export async function deleteProjectStatusOption(client: PoolClient, userId: string, projectId: string, optionId: string) {
  await client.query("BEGIN");
  try {
    await requireOwner(client, userId, projectId);
    const option = await client.query(`SELECT id::text, key, name, category, color, position, canonical_status
      FROM project_status_options WHERE project_id = $1::bigint AND id = $2::bigint FOR UPDATE`, [projectId, optionId]);
    if (!option.rows[0]) throw new ProjectStatusOptionNotFoundError(optionId);
    await client.query("UPDATE tasks SET project_status_option_id = NULL WHERE project_status_option_id = $1::bigint", [optionId]);
    await client.query("DELETE FROM project_status_options WHERE project_id = $1::bigint AND id = $2::bigint", [projectId, optionId]);
    await client.query("COMMIT");
  } catch (error) { await client.query("ROLLBACK"); throw error; }
}
