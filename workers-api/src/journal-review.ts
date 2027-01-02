import type { PoolClient } from "pg";
import { JournalEntryFilterError } from "./journal-entries.ts";

const TOKYO = "Asia/Tokyo";
const DAY = 86_400_000;
const TASK_LIMIT = 100;
const key = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export function reviewRange(params: URLSearchParams, now = new Date()) {
  const period = params.get("period") ?? "week";
  if (params.getAll("period").length > 1 || (period !== "week" && period !== "month")) {
    throw new JournalEntryFilterError("period");
  }
  const today = new Intl.DateTimeFormat("en-CA", {
    timeZone: TOKYO, year: "numeric", month: "2-digit", day: "2-digit",
  }).format(now);
  const anchor = params.get("anchor") ?? today;
  // UTC arithmetic here represents calendar dates, not instants.
  const date = new Date(anchor + "T00:00:00Z");
  if (params.getAll("anchor").length > 1 || !/^\d{4}-\d{2}-\d{2}$/.test(anchor) ||
      anchor.startsWith("0000") || !Number.isFinite(+date) || key(+date) !== anchor) {
    throw new JournalEntryFilterError("anchor");
  }
  if (period === "week") date.setUTCDate(date.getUTCDate() - (date.getUTCDay() + 6) % 7);
  else date.setUTCDate(1);
  const from = key(+date);
  if (from > today) throw new JournalEntryFilterError("anchor");
  const start = +date;
  if (period === "week") date.setUTCDate(date.getUTCDate() + 6);
  else date.setUTCMonth(date.getUTCMonth() + 1, 0);
  const days = Array.from({ length: (+date - start) / DAY + 1 }, (_, i) => key(start + i * DAY));
  return { period, from, to: key(+date), time_zone: TOKYO, days };
}

export type ReviewRange = ReturnType<typeof reviewRange>;

// UTC timestamps without time zone. Keep the exclusive upper bound off the indexed columns.
const bounds = `WITH bounds AS (
  SELECT ($2::date::timestamp AT TIME ZONE 'Asia/Tokyo' AT TIME ZONE 'UTC') AS lo,
         (($3::date + 1)::timestamp AT TIME ZONE 'Asia/Tokyo' AT TIME ZONE 'UTC') AS hi
)`;

type Entry = { id: string; entry_date: string; mode: string; title: string; body: string };

// Look beyond the excerpt so goals near the end of a long entry are still found.
function goalCandidates(entries: Entry[]) {
  const pattern = /(目標|今週|来週|続けたい|継続する|習慣|達成したい|取り組みたい|改善したい|始めたい|やりたい|実行する|挑戦する)/;
  const candidates = new Map<string, string>();
  for (const entry of entries) {
    for (const sentence of [entry.title, entry.body].join("。").split(/[\n。！？!?]+/)) {
      const text = sentence.replace(/\s+/g, " ").trim();
      if (text.length >= 4 && pattern.test(text) && !candidates.has(text)) candidates.set(text, entry.entry_date);
      if (candidates.size === 3) break;
    }
    if (candidates.size === 3) break;
  }
  return Array.from(candidates, ([text, date]) => ({ date, text: [...text].slice(0, 120).join("") }));
}

export async function queryJournalReview(client: PoolClient, userId: string, { days, ...range }: ReviewRange) {
  const args = [userId, range.from, range.to];
  // The list is bounded independently of the daily and project totals.
  const { rows: [tasks] } = await client.query(`${bounds}, completed AS (
    SELECT t.id, t.title, t.approved_at,
           (t.approved_at AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Tokyo')::date::text AS completed_on,
           p.id::text AS project_id, COALESCE(p.name, 'プロジェクトなし') AS project_name
    FROM tasks t LEFT JOIN projects p ON p.id = t.project_id
      AND (p.user_id = $1 OR EXISTS (
        SELECT 1 FROM project_memberships pm WHERE pm.project_id = p.id AND pm.user_id = $1
      ))
    CROSS JOIN bounds
    WHERE t.user_id = $1 AND t.status = 'approved' AND t.approved_at >= lo AND t.approved_at < hi
  )
  SELECT (SELECT count(*)::int FROM completed) AS completed_count,
    ARRAY(SELECT row_to_json(item) FROM (
      SELECT id::text, title, completed_on, project_id, project_name FROM completed c
      ORDER BY approved_at DESC, c.id DESC LIMIT ${TASK_LIMIT}
    ) item) AS items,
    ARRAY(SELECT row_to_json(project) FROM (
      SELECT project_id, project_name, count(*)::int AS completed_count
      FROM completed GROUP BY project_id, project_name ORDER BY completed_count DESC, project_id
    ) project) AS by_project,
    (SELECT json_object_agg(completed_on, n) FROM (
      SELECT completed_on, count(*) AS n FROM completed GROUP BY completed_on
    ) counts) AS daily`, args);

  const focus = await client.query<{ date: string; seconds: number }>(`${bounds}
    SELECT (ended_at AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Tokyo')::date::text AS date,
           sum(duration_seconds)::int AS seconds
    FROM focus_sessions CROSS JOIN bounds
    WHERE user_id = $1 AND status = 'completed' AND ended_at >= lo AND ended_at < hi
    GROUP BY 1`, args);
  const seconds = new Map(focus.rows.map(row => [row.date, row.seconds]));

  const { rows: entries } = await client.query<Entry>(
    `SELECT id::text, entry_date::text, mode, title, body FROM journal_entries
     WHERE user_id = $1 AND entry_date BETWEEN $2::date AND $3::date
     ORDER BY entry_date DESC, created_at DESC, journal_entries.id DESC`, args);
  const recorded = new Map<string, number>();
  for (const { entry_date } of entries) recorded.set(entry_date, (recorded.get(entry_date) ?? 0) + 1);

  const { rows: documents } = await client.query(`${bounds}
    SELECT id::text, title, protection_enabled,
           created_at >= lo AND created_at < hi AS created_in_period,
           updated_at >= lo AND updated_at < hi AS updated_in_period
    FROM documents CROSS JOIN bounds
    WHERE user_id = $1 AND ((created_at >= lo AND created_at < hi) OR (updated_at >= lo AND updated_at < hi))
    ORDER BY updated_at DESC, documents.id DESC`, args);

  return { journal_review: {
    ...range,
    tasks: {
      completed_count: tasks.completed_count, items: tasks.items, by_project: tasks.by_project,
      truncated: tasks.completed_count > TASK_LIMIT,
      days: days.map(date => ({ date, completed_count: tasks.daily?.[date] ?? 0 })),
    },
    focus: {
      total_seconds: focus.rows.reduce((sum, row) => sum + row.seconds, 0),
      days: days.map(date => ({ date, seconds: seconds.get(date) ?? 0 })),
    },
    journal: {
      entry_count: entries.length, recorded_day_count: recorded.size,
      days: days.map(date => ({ date, entry_count: recorded.get(date) ?? 0 })),
      items: entries.map(({ body, ...entry }) => ({ ...entry, excerpt: [...body].slice(0, 120).join("") })),
      goal_candidates: goalCandidates(entries),
    },
    documents: {
      created_count: documents.filter(d => d.created_in_period).length,
      updated_count: documents.filter(d => d.updated_in_period && !d.created_in_period).length,
      items: documents,
    },
  } };
}
