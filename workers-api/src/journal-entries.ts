import type { PoolClient, QueryResultRow } from "pg";

const MODES = new Set(["focus", "inner"]);
const DAY_MS = 86_400_000;

export class JournalEntryNotFoundError extends Error {
  constructor(id: string) { super(`Couldn't find JournalEntry with 'id'=${id}`); }
}
export class JournalEntryFilterError extends Error {
  parameter: string;
  constructor(parameter: string) { super(`${parameter} の形式が正しくありません`); this.parameter = parameter; }
}
export class JournalEntryValidationError extends Error {
  details: Record<string, string[]>;
  constructor(details: Record<string, string[]>) { super("Validation failed"); this.details = details; }
}

function iso(value: unknown): string {
  return (value instanceof Date ? value : new Date(String(value))).toISOString().replace(/\.\d{3}Z$/, "Z");
}

function payload(row: QueryResultRow) {
  const entryDate = row.entry_date instanceof Date ? row.entry_date.toISOString().slice(0, 10) : String(row.entry_date);
  return {
    id: String(row.id), entry_date: entryDate, mode: row.mode,
    title: row.title, body: row.body, created_at: iso(row.created_at), updated_at: iso(row.updated_at),
  };
}

function dateValue(value: unknown): string | null {
  const text = typeof value === "string" ? value : "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return null;
  const date = new Date(`${text}T00:00:00Z`);
  return Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== text ? null : text;
}

function normalizeInput(input: Record<string, unknown>, creating: boolean) {
  const details: Record<string, string[]> = {};
  const values: Record<string, string> = {};
  if (creating || Object.hasOwn(input, "entry_date")) {
    const value = dateValue(input.entry_date);
    if (!value) details.entry_date = ["can't be blank"];
    else values.entry_date = value;
  }
  if (creating || Object.hasOwn(input, "mode")) {
    const value = creating && input.mode == null ? "focus" : String(input.mode ?? "");
    if (!MODES.has(value)) details.mode = ["is not included in the list"];
    else values.mode = value;
  }
  if (creating || Object.hasOwn(input, "title")) {
    const value = input.title == null ? "" : String(input.title);
    if ([...value].length > 200) details.title = ["is too long (maximum is 200 characters)"];
    else values.title = value;
  }
  if (creating || Object.hasOwn(input, "body")) {
    const value = input.body == null ? "" : String(input.body);
    if (!value.trim()) details.body = ["can't be blank"];
    else values.body = value;
  }
  if (Object.keys(details).length) throw new JournalEntryValidationError(details);
  return values;
}

export async function queryJournalEntries(
  client: PoolClient,
  userId: string,
  input: { date?: string; from?: string; to?: string; mode?: string; summary?: string },
) {
  const rangeRequested = input.from !== undefined || input.to !== undefined;
  const datePresent = Boolean(input.date?.trim());
  const date = datePresent ? dateValue(input.date) : null;
  if (datePresent && (!date || rangeRequested)) throw new JournalEntryFilterError(rangeRequested ? "date_range" : "date");
  let from: string | null = null;
  let to: string | null = null;
  if (rangeRequested) {
    from = dateValue(input.from); to = dateValue(input.to);
    if (!from || !to) throw new JournalEntryFilterError("date_range");
    const days = (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS;
    if (days < 0 || days > 365) throw new JournalEntryFilterError("date_range");
  }
  const mode = input.mode?.trim() || undefined;
  if (mode && !MODES.has(mode)) throw new JournalEntryFilterError("mode");
  const summary = input.summary?.trim() || undefined;
  if (summary && (!["dates", "counts"].includes(summary) || !rangeRequested)) throw new JournalEntryFilterError("summary");

  const conditions = ["user_id = $1::bigint"];
  const values: unknown[] = [userId];
  if (date) { values.push(date); conditions.push(`entry_date = $${values.length}::date`); }
  if (from && to) { values.push(from, to); conditions.push(`entry_date BETWEEN $${values.length - 1}::date AND $${values.length}::date`); }
  if (mode) { values.push(mode); conditions.push(`mode = $${values.length}`); }
  if (summary === "counts") {
    const result = await client.query(`SELECT entry_date::text, count(*)::int AS count FROM journal_entries
      WHERE ${conditions.join(" AND ")} GROUP BY entry_date`, values);
    return { journal_entry_counts: Object.fromEntries(result.rows.map(row => [row.entry_date, row.count])) };
  }
  if (summary === "dates") {
    const result = await client.query(`SELECT DISTINCT entry_date::text FROM journal_entries
      WHERE ${conditions.join(" AND ")} ORDER BY entry_date DESC`, values);
    return { journal_entry_dates: result.rows.map((row) => String(row.entry_date)) };
  }
  const result = await client.query(`SELECT id, entry_date::text, mode, title, body, created_at, updated_at
    FROM journal_entries WHERE ${conditions.join(" AND ")}
    ORDER BY entry_date DESC, created_at DESC`, values);
  return { journal_entries: result.rows.map(payload) };
}

export async function queryJournalEntry(client: PoolClient, userId: string, id: string) {
  const result = await client.query(`SELECT id, entry_date::text, mode, title, body, created_at, updated_at
    FROM journal_entries WHERE id = $1::bigint AND user_id = $2::bigint LIMIT 1`, [id, userId]);
  if (!result.rows[0]) throw new JournalEntryNotFoundError(id);
  return { journal_entry: payload(result.rows[0]) };
}

export async function createJournalEntry(client: PoolClient, userId: string, input: Record<string, unknown>) {
  const values = normalizeInput(input, true);
  const result = await client.query(`INSERT INTO journal_entries
    (user_id, entry_date, mode, title, body, created_at, updated_at)
    VALUES ($1::bigint, $2::date, $3, $4, $5, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
    RETURNING id, entry_date::text, mode, title, body, created_at, updated_at`,
  [userId, values.entry_date, values.mode, values.title, values.body]);
  return { journal_entry: payload(result.rows[0]) };
}

export async function updateJournalEntry(client: PoolClient, userId: string, id: string, input: Record<string, unknown>) {
  const values = normalizeInput(input, false);
  if (Object.keys(values).length === 0) return queryJournalEntry(client, userId, id);
  const keys = ["entry_date", "mode", "title", "body"] as const;
  const assignments: string[] = [];
  const params: unknown[] = [id, userId];
  for (const key of keys) {
    if (!Object.hasOwn(values, key)) continue;
    params.push(values[key]);
    assignments.push(`${key} = $${params.length}${key === "entry_date" ? "::date" : ""}`);
  }
  assignments.push("updated_at = CURRENT_TIMESTAMP");
  const result = await client.query(`UPDATE journal_entries SET ${assignments.join(", ")}
    WHERE id = $1::bigint AND user_id = $2::bigint
    RETURNING id, entry_date::text, mode, title, body, created_at, updated_at`, params);
  if (!result.rows[0]) throw new JournalEntryNotFoundError(id);
  return { journal_entry: payload(result.rows[0]) };
}

export async function deleteJournalEntry(client: PoolClient, userId: string, id: string) {
  const result = await client.query("DELETE FROM journal_entries WHERE id = $1::bigint AND user_id = $2::bigint RETURNING id", [id, userId]);
  if (!result.rows[0]) throw new JournalEntryNotFoundError(id);
}
