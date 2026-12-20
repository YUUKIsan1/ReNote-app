import type { PoolClient } from "pg";
import { calendarFeatures } from "./calendar-sharing.ts";
import { generateProjectInviteToken } from "./project-invites.ts";

type Action =
  | { kind: "public" | "mine" | "register" | "cancel"; slug: string }
  | { kind: "settings"; id: string; input?: unknown };

export class RegistrationError extends Error {
  status: number;
  code: string;
  constructor(status = 404, code = "not_found", message = "イベントが見つかりません") {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function invalid(message: string): never {
  throw new RegistrationError(422, "validation_failed", message);
}

function settingsInput(input: unknown) {
  if (!input || typeof input !== "object") invalid("公開設定を確認してください");
  const { registration_enabled, capacity, location, online_url } = input as Record<string, unknown>;
  if (typeof registration_enabled !== "boolean") invalid("公開設定を確認してください");
  if (capacity !== null && (typeof capacity !== "number" || !Number.isInteger(capacity) || capacity < 1 || capacity > 2147483647)) {
    invalid("定員は1以上の整数で入力してください");
  }
  if (typeof location !== "string" || location.length > 300 || location.includes("\0")) invalid("場所は300文字以内で入力してください");
  if (typeof online_url !== "string" || online_url.length > 2048) invalid("オンライン参加用URLを確認してください");
  const url = online_url.trim();
  if (url) {
    const parsed = URL.parse(url);
    if (!parsed || !/^https:\/\/[^\s\\/]/.test(url) || /[\s\\\x00-\x1f]/.test(url) ||
        parsed.protocol !== "https:" || parsed.username || parsed.password) invalid("参加用URLは https で入力してください");
  }
  return { enabled: registration_enabled, capacity, location: location.trim(), url };
}

// The anonymous query never selects a meeting URL, list, participant, or internal identifier.
async function publicEvent(db: PoolClient, slug: string) {
  const { rows: [event] } = await db.query(`SELECT e.title,e.description,e.start_at,e.end_at,e.location,
      u.display_name,u.username,u.avatar_url,
      e.capacity - (SELECT count(*)::int FROM calendar_event_registrations r
        WHERE r.calendar_event_id=e.id AND r.status='registered') AS remaining
    FROM calendar_events e JOIN users u ON u.id=e.user_id
    WHERE e.public_slug=$1 AND e.registration_enabled`, [slug]);
  if (!event) throw new RegistrationError();
  const { title, description, start_at, end_at, location, remaining, display_name, username, avatar_url } = event;
  return { title, description, start_at, end_at, location, remaining, host: { display_name, username, avatar_url } };
}

async function settings(db: PoolClient, user: string, id: string, input?: unknown) {
  if (!/^[1-9]\d{0,18}$/.test(id) || BigInt(id) > 9223372036854775807n) throw new RegistrationError();
  if (input !== undefined) {
    const lock = await db.query("SELECT id FROM calendar_events WHERE id=$1 AND user_id=$2 FOR UPDATE", [id,user]);
    if (!lock.rowCount) throw new RegistrationError();
    const { enabled, capacity, location, url } = settingsInput(input);
    if (capacity !== null) {
      const { rows: [row] } = await db.query(`SELECT count(*)::int AS used FROM calendar_event_registrations
        WHERE calendar_event_id=$1 AND status='registered'`, [id]);
      if (capacity < row.used) invalid("申し込み人数より少ない定員には変更できません");
    }
    await db.query(`UPDATE calendar_events SET registration_enabled=$3,
      public_slug=CASE WHEN $3 THEN COALESCE(public_slug,$4) ELSE public_slug END,
      capacity=$5,location=$6,online_url=$7,updated_at=now() WHERE id=$1 AND user_id=$2`,
    [id,user,enabled,generateProjectInviteToken(),capacity,location || (url ? "オンライン開催" : ""),url]);
  }
  const { rows: [result] } = await db.query(`SELECT e.registration_enabled,e.public_slug,e.capacity,e.location,e.online_url,
      (SELECT COALESCE(json_agg(json_build_object('display_name',u.display_name,'username',u.username,
        'registered_at',r.updated_at) ORDER BY r.updated_at,r.id),'[]') FROM calendar_event_registrations r
        JOIN users u ON u.id=r.user_id WHERE r.calendar_event_id=e.id AND r.status='registered') AS attendees
    FROM calendar_events e WHERE e.id=$1 AND e.user_id=$2`, [id,user]);
  if (!result) throw new RegistrationError();
  return result;
}

async function mine(db: PoolClient, user: string, slug: string) {
  const { rows: [state] } = await db.query(`SELECT e.user_id=$2 AS organizer, s.registered,
    e.capacity-s.used AS remaining, CASE WHEN e.user_id=$2 OR s.registered THEN e.online_url END AS online_url
    FROM calendar_events e CROSS JOIN LATERAL (
      SELECT count(*)::int AS used,COALESCE(bool_or(r.user_id=$2),false) AS registered
      FROM calendar_event_registrations r WHERE r.calendar_event_id=e.id AND r.status='registered'
    ) s WHERE e.public_slug=$1 AND e.registration_enabled`, [slug,user]);
  if (!state) throw new RegistrationError();
  return state;
}

async function changeSeat(db: PoolClient, user: string, slug: string, cancel: boolean) {
  const { rows: [event] } = await db.query(`SELECT id,user_id,capacity FROM calendar_events
    WHERE public_slug=$1 AND registration_enabled FOR UPDATE`, [slug]);
  if (!event) throw new RegistrationError();
  if (String(event.user_id) === user) invalid("主催者は申し込めません");
  if (cancel) {
    await db.query(`UPDATE calendar_event_registrations SET status='canceled', updated_at=clock_timestamp()
      WHERE calendar_event_id=$1 AND user_id=$2 AND status='registered'`, [event.id,user]);
  } else {
    // Count in a new READ COMMITTED snapshot after waiting for the event lock.
    const { rows: [seats] } = await db.query(`SELECT count(*)::int AS used, bool_or(user_id=$2) AS joined,
      (SELECT end_at <= clock_timestamp() AT TIME ZONE 'UTC' FROM calendar_events WHERE id=$1) AS ended
      FROM calendar_event_registrations WHERE calendar_event_id=$1 AND status='registered'`, [event.id,user]);
    if (!seats.joined) {
      if (seats.ended) invalid("このイベントは終了しました");
      if (event.capacity !== null && seats.used >= event.capacity) throw new RegistrationError(409, "event_full", "満席です");
      await db.query(`INSERT INTO calendar_event_registrations (calendar_event_id,user_id) VALUES ($1,$2)
        ON CONFLICT (calendar_event_id,user_id) DO UPDATE SET status='registered',updated_at=clock_timestamp()`, [event.id,user]);
    }
  }
  return mine(db,user,slug);
}

export async function eventRegistration(db: PoolClient, user: string, action: Action) {
  if ("slug" in action && !/^[A-Za-z0-9]{24}$/.test(action.slug)) throw new RegistrationError();
  if (!(await calendarFeatures(db)).registrations) throw new RegistrationError(503, "service_unavailable", "公開イベントは準備中です");
  if (action.kind === "public") return publicEvent(db,action.slug);
  if (!user) throw new RegistrationError();
  if (action.kind === "mine") return mine(db,user,action.slug);
  if (action.kind === "settings" && action.input === undefined) return settings(db,user,action.id);
  await db.query("BEGIN");
  try {
    const result = action.kind === "settings"
      ? await settings(db,user,action.id,action.input)
      : await changeSeat(db,user,action.slug,action.kind === "cancel");
    await db.query("COMMIT");
    return result;
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  }
}

export type { Action as RegistrationAction };
