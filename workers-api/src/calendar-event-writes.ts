import { sharingReady } from "./calendar-sharing.ts";
import type { PoolClient } from "pg";
import type { EventsEnv, EventsOptions } from "./google-calendar-events.ts";
import { writebackGoogleCalendarEvent } from "./google-calendar-writeback.ts";

const VISIBILITIES = new Set(["private", "busy"]);

export class CalendarEventNotFoundError extends Error {
  constructor(message = "Couldn't find CalendarEvent") { super(message); this.name = "CalendarEventNotFoundError"; }
}
export class CalendarEventValidationError extends Error {
  details: Record<string, string[]>;
  constructor(message: string, details: Record<string, string[]>) { super(message); this.name = "CalendarEventValidationError"; this.details = details; }
}

function eventInput(input: Record<string, unknown>, currentVisibility = "private") {
  const calendarListId = String(input.calendar_list_id ?? "");
  const title = typeof input.title === "string" ? input.title.trim() : "";
  const description = input.description == null ? "" : String(input.description);
  const parseTime = (raw: unknown) => {
    const value = String(raw ?? "");
    return new Date(/(?:Z|[+-]\d{2}:?\d{2})$/i.test(value) ? value : `${value}+09:00`);
  };
  const start = parseTime(input.start_at);
  const end = parseTime(input.end_at);
  const visibility = input.visibility == null ? currentVisibility : String(input.visibility);
  if (!/^\d+$/.test(calendarListId)) throw new CalendarEventValidationError("Calendar list must exist", { calendar_list: ["must exist"] });
  if (!title) throw new CalendarEventValidationError("Title can't be blank", { title: ["can't be blank"] });
  if (Number.isNaN(start.getTime())) throw new CalendarEventValidationError("Start at can't be blank", { start_at: ["can't be blank"] });
  if (Number.isNaN(end.getTime())) throw new CalendarEventValidationError("End at can't be blank", { end_at: ["can't be blank"] });
  if (end <= start) throw new CalendarEventValidationError("End at must be after start_at", { end_at: ["must be after start_at"] });
  if (!VISIBILITIES.has(visibility)) throw new CalendarEventValidationError("Visibility is not included in the list", { visibility: ["is not included in the list"] });
  return { calendarListId, title, description, startAt: start.toISOString(), endAt: end.toISOString(), visibility };
}

function participantIds(input: Record<string, unknown>, userId: string): string[] | null {
  if (!("participant_user_ids" in input)) return null;
  const raw = Array.isArray(input.participant_user_ids) ? input.participant_user_ids : [];
  return [...new Set(raw.map(String).map((id) => id.trim()).filter(Boolean)
    .map((id) => String(Number.parseInt(id, 10) || 0)).filter((id) => id !== userId))];
}

function meetCandidates(input: Record<string, unknown>): string[] | null | undefined {
  if (!("meet_candidates" in input)) return undefined;
  const raw = Array.isArray(input.meet_candidates) ? input.meet_candidates : [];
  const parsed = [...new Set(raw.map((item) => {
    const value = String(item ?? "");
    const time = new Date(/(?:Z|[+-]\d{2}:?\d{2})$/i.test(value) ? value : `${value}+09:00`);
    return Number.isNaN(time.getTime()) ? null : time.toISOString();
  }).filter((item): item is string => item !== null))];
  return parsed.length ? parsed : null;
}

async function writableList(client: PoolClient, userId: string, id: string) {
  if (id.length > 19 || BigInt(id) > 9223372036854775807n) throw new CalendarEventNotFoundError("Couldn't find CalendarList");
  const args = [id, userId];
  if ((await client.query("SELECT id FROM calendar_lists WHERE id = $1::bigint AND user_id = $2::bigint FOR SHARE", args)).rows[0]) return;
  // Serialize with detach/delete and re-read the membership after acquiring the lock.
  if (await sharingReady(client) && (await client.query(`SELECT id FROM calendar_lists l WHERE id=$1 AND EXISTS
      (SELECT FROM calendar_list_memberships WHERE calendar_list_id=l.id AND user_id=$2) FOR SHARE`, args)).rows[0]
    && (await client.query("SELECT 1 FROM calendar_list_memberships WHERE calendar_list_id=$1 AND user_id=$2", args)).rows[0]) return;
  throw new CalendarEventNotFoundError("Couldn't find CalendarList");
}

async function validParticipants(client: PoolClient, ids: string[]) {
  if (!ids.length) return;
  const rows = (await client.query("SELECT id FROM users WHERE id = ANY($1::bigint[])", [ids])).rows;
  if (rows.length !== ids.length) throw new CalendarEventNotFoundError("参加者が見つかりません。");
}

async function invite(client: PoolClient, ownerId: string, title: string, ids: string[]) {
  if (!ids.length) return;
  await client.query(`INSERT INTO notifications (user_id, kind, title, body, cta, is_read, created_at, updated_at)
    SELECT invited.id, 'system', '共有予定に招待されました',
      '@' || owner.username || ' さんから「' || $2 || '」への招待があります。',
      '{"label":"カレンダーを見る","href":"/calendar"}'::jsonb, FALSE, NOW(), NOW()
    FROM users invited CROSS JOIN users owner
    WHERE invited.id = ANY($3::bigint[]) AND owner.id = $1::bigint`, [ownerId, title, ids]);
}

function writebackResult(id: string, googleSyncError: string | null) {
  return googleSyncError ? { event: { id }, google_sync_error: googleSyncError } : { event: { id } };
}

export async function createCalendarEvent(client: PoolClient, userId: string, input: Record<string, unknown>, env?: EventsEnv, options?: EventsOptions) {
  const values = eventInput(input);
  const ids = participantIds(input, userId) ?? [];
  const candidates = meetCandidates(input) ?? null;
  await client.query("BEGIN");
  try {
    await writableList(client, userId, values.calendarListId);
    await validParticipants(client, ids);
    const event = (await client.query(`INSERT INTO calendar_events
      (user_id, calendar_list_id, title, description, start_at, end_at, visibility, meet_candidates, created_at, updated_at)
      VALUES ($1::bigint, $2::bigint, $3, $4, $5::timestamptz, $6::timestamptz, $7, $8::jsonb, NOW(), NOW()) RETURNING id`,
    [userId, values.calendarListId, values.title, values.description, values.startAt, values.endAt, values.visibility,
      candidates ? JSON.stringify(candidates) : null])).rows[0];
    if (ids.length) await client.query(`INSERT INTO calendar_event_participants
      (calendar_event_id, user_id, response_status, created_at, updated_at)
      SELECT $1::bigint, id, 'needs_action', NOW(), NOW() FROM users WHERE id = ANY($2::bigint[])`, [event.id, ids]);
    await invite(client, userId, values.title, ids);
    await client.query("COMMIT");
    const googleSyncError = env ? await writebackGoogleCalendarEvent(client, userId,
      { id: String(event.id), googleEventId: null, title: values.title, description: values.description, startAt: values.startAt, endAt: values.endAt }, env, options) : null;
    return writebackResult(String(event.id), googleSyncError);
  } catch (error) { await client.query("ROLLBACK"); throw error; }
}

export async function updateCalendarEvent(client: PoolClient, userId: string, id: string, input: Record<string, unknown>, env?: EventsEnv, options?: EventsOptions) {
  await client.query("BEGIN");
  try {
    // Use the same list-before-event lock order as removal and label deletion.
    const destination = String(input.calendar_list_id ?? "");
    if (/^\d+$/.test(destination)) await writableList(client, userId, destination);
    const current = (await client.query(`SELECT id, visibility, start_at, end_at, google_event_id, meet_candidates FROM calendar_events
      WHERE id = $1::bigint AND user_id = $2::bigint FOR UPDATE`, [id, userId])).rows[0];
    if (!current) throw new CalendarEventNotFoundError();
    const values = eventInput(input, current.visibility);
    const nextIds = participantIds(input, userId);
    let added: string[] = [];
    if (nextIds) {
      await validParticipants(client, nextIds);
      const existing = (await client.query("SELECT user_id FROM calendar_event_participants WHERE calendar_event_id = $1::bigint", [id])).rows.map((row) => String(row.user_id));
      added = nextIds.filter((user) => !existing.includes(user));
      const removed = existing.filter((user) => !nextIds.includes(user));
      if (removed.length) await client.query("DELETE FROM calendar_event_participants WHERE calendar_event_id = $1::bigint AND user_id = ANY($2::bigint[])", [id, removed]);
      if (added.length) await client.query(`INSERT INTO calendar_event_participants
        (calendar_event_id, user_id, response_status, created_at, updated_at)
        SELECT $1::bigint, id, 'needs_action', NOW(), NOW() FROM users WHERE id = ANY($2::bigint[])`, [id, added]);
    }
    const changed = new Date(current.start_at).getTime() !== new Date(values.startAt).getTime()
      || new Date(current.end_at).getTime() !== new Date(values.endAt).getTime();
    const candidates = meetCandidates(input);
    const nextCandidates = candidates !== undefined ? (candidates ? JSON.stringify(candidates) : null)
      : changed ? null : current.meet_candidates;
    await client.query(`UPDATE calendar_events SET calendar_list_id = $3::bigint, title = $4, description = $5,
      start_at = $6::timestamptz, end_at = $7::timestamptz, visibility = $8, meet_candidates = $9::jsonb,
      reminder_sent_at = CASE WHEN $10 THEN NULL ELSE reminder_sent_at END, updated_at = NOW()
      WHERE id = $1::bigint AND user_id = $2::bigint`,
    [id, userId, values.calendarListId, values.title, values.description, values.startAt, values.endAt,
      values.visibility, nextCandidates, changed]);
    if (changed) await client.query("UPDATE calendar_event_participants SET response_status = 'needs_action', updated_at = NOW() WHERE calendar_event_id = $1::bigint", [id]);
    await invite(client, userId, values.title, added);
    await client.query("COMMIT");
    const googleSyncError = env ? await writebackGoogleCalendarEvent(client, userId,
      { id: String(id), googleEventId: current.google_event_id ?? null, title: values.title, description: values.description, startAt: values.startAt, endAt: values.endAt }, env, options) : null;
    return writebackResult(String(id), googleSyncError);
  } catch (error) { await client.query("ROLLBACK"); throw error; }
}

const SLOT_LABEL_FORMATTER = new Intl.DateTimeFormat("ja-JP", {
  timeZone: "Asia/Tokyo", month: "long", day: "numeric", hour: "2-digit", minute: "2-digit",
});
const slotLabel = (slot: Date) => SLOT_LABEL_FORMATTER.format(slot);

export async function chooseCalendarEventSlot(client: PoolClient, userId: string, eventId: string, rawStartAt: unknown, env?: EventsEnv, options?: EventsOptions) {
  const chosenValue = String(rawStartAt ?? "");
  const chosen = new Date(/(?:Z|[+-]\d{2}:?\d{2})$/i.test(chosenValue) ? chosenValue : `${chosenValue}+09:00`);
  if (!chosenValue || Number.isNaN(chosen.getTime())) {
    throw new CalendarEventValidationError("候補に含まれる日時を指定してください", { start_at: ["is not a candidate"] });
  }
  await client.query("BEGIN");
  try {
    const event = (await client.query(`SELECT e.id, e.user_id, e.title, e.description, e.start_at, e.end_at,
      e.google_event_id, e.meet_candidates FROM calendar_events e WHERE e.id = $1::bigint FOR UPDATE`, [eventId])).rows[0];
    if (!event) throw new CalendarEventNotFoundError();
    const isOwner = String(event.user_id) === userId;
    const participantRow = isOwner ? null
      : (await client.query(`SELECT user_id FROM calendar_event_participants
        WHERE calendar_event_id = $1::bigint AND user_id = $2::bigint`, [eventId, userId])).rows[0];
    if (!isOwner && !participantRow) throw new CalendarEventNotFoundError();
    const candidates = Array.isArray(event.meet_candidates) ? event.meet_candidates : [];
    if (!candidates.some((item: unknown) => new Date(String(item)).getTime() === chosen.getTime())) {
      throw new CalendarEventValidationError("候補に含まれる日時を指定してください", { start_at: ["is not a candidate"] });
    }
    const nextEnd = new Date(chosen.getTime() + new Date(event.end_at).getTime() - new Date(event.start_at).getTime());
    await client.query(`UPDATE calendar_events SET start_at = $2::timestamptz, end_at = $3::timestamptz,
      meet_candidates = NULL, reminder_sent_at = NULL, updated_at = NOW() WHERE id = $1::bigint`,
    [eventId, chosen.toISOString(), nextEnd.toISOString()]);
    await client.query("UPDATE calendar_event_participants SET response_status = 'needs_action', updated_at = NOW() WHERE calendar_event_id = $1::bigint", [eventId]);
    if (participantRow) {
      await client.query("UPDATE calendar_event_participants SET response_status = 'accepted', updated_at = NOW() WHERE calendar_event_id = $1::bigint AND user_id = $2::bigint", [eventId, userId]);
      await client.query(`INSERT INTO notifications (user_id, kind, title, body, cta, is_read, created_at, updated_at)
        SELECT $1::bigint, 'system', '共有予定への回答',
          '@' || actor.username || ' さんが「' || $3 || '」に ' || $4 || ' の枠を選びました。',
          '{"label":"カレンダーを見る","href":"/calendar"}'::jsonb, FALSE, NOW(), NOW()
        FROM users actor WHERE actor.id = $2::bigint`, [event.user_id, userId, event.title, slotLabel(chosen)]);
    } else {
      await client.query(`INSERT INTO notifications (user_id, kind, title, body, cta, is_read, created_at, updated_at)
        SELECT cep.user_id, 'system', '予定が確定しました',
          '「' || $2 || '」が ' || $3 || ' に確定しました。',
          '{"label":"カレンダーを見る","href":"/calendar"}'::jsonb, FALSE, NOW(), NOW()
        FROM calendar_event_participants cep WHERE cep.calendar_event_id = $1::bigint`, [eventId, event.title, slotLabel(chosen)]);
    }
    await client.query("COMMIT");
    const googleSyncError = env ? await writebackGoogleCalendarEvent(client, String(event.user_id),
      { id: String(eventId), googleEventId: event.google_event_id ?? null, title: event.title,
        description: String(event.description ?? ""), startAt: chosen.toISOString(), endAt: nextEnd.toISOString() },
      env, options) : null;
    return writebackResult(String(eventId), googleSyncError);
  } catch (error) { await client.query("ROLLBACK"); throw error; }
}
