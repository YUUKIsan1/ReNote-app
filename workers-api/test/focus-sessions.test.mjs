import assert from "node:assert/strict";
import test from "node:test";
import { ChannelNotFoundError } from "../src/channels.ts";
import {
  createFocusSession, FocusSessionActiveConflictError, FocusSessionInvalidTransitionError,
  FocusSessionNotFoundError, FocusSessionValidationError, queryFocusSessions, transitionFocusSession,
} from "../src/focus-sessions.ts";

function clientWith(rows) {
  const calls = [];
  return { calls, async query(text, values) { calls.push({ text, values }); return { rows: rows.shift() ?? [] }; } };
}

const session = {
  id: "11", status: "running", planned_seconds: 1500, duration_seconds: 0, paused_seconds: 30,
  started_at: new Date("2026-08-06T00:00:00Z"), paused_at: null, ended_at: null,
  current_at: new Date("2026-08-06T00:02:30Z"), channel_id: "3", channel_name: "Focus",
  channel_slug: "focus", channel_color: "indigo", task_id: "8", task_title: "Private",
};

test("focus state owner-scopes the active session and omits summary when Rails boolean is false", async () => {
  const client = clientWith([[session]]);
  const payload = await queryFocusSessions(client, "7", { includeSummary: false });
  assert.equal(payload.active_session.id, "11");
  assert.equal(payload.active_session.elapsed_seconds, 120);
  assert.deepEqual(payload.active_members, []);
  assert.equal(Object.hasOwn(payload, "summary"), false);
  assert.match(client.calls[0].text, /f\.user_id = \$1::bigint/);
});

test("focus channel activity requires access and includes only current members without tasks", async () => {
  const member = { ...session, user_id: "9", username: "member", display_name: "Member", intention: "Read" };
  const client = clientWith([[{ id: "3" }], [session], [member]]);
  const payload = await queryFocusSessions(client, "7", { channelSlug: "focus", includeSummary: false });
  assert.equal(payload.active_members[0].user.initials, "ME");
  assert.equal(payload.active_members[0].intention, "Read");
  assert.equal(payload.active_members[0].task, null);
  assert.match(client.calls[2].text, /JOIN channel_memberships/);
  assert.match(client.calls[2].text, /u\.username/);
  assert.match(client.calls[2].text, /u\.display_name/);
  assert.doesNotMatch(client.calls[2].text, /task_title/);
  assert.match(client.calls[2].text, /cm\.channel_id = \$1::bigint/);
  assert.deepEqual(client.calls[2].values, ["3", "7"]);

  await assert.rejects(
    queryFocusSessions(clientWith([[]]), "7", { channelSlug: "private", includeSummary: false }),
    ChannelNotFoundError,
  );
});

test("focus summary keeps Tokyo dates, totals, streak, and a 365-day zero-filled heatmap", async () => {
  const client = clientWith([
    [],
    [{ today_seconds: "300", week_seconds: "900", total_seconds: "1200" }],
    [{ focus_date: "2026-08-06", seconds: "300" }, { focus_date: "2026-08-05", seconds: "600" }],
  ]);
  const payload = await queryFocusSessions(client, "7", { includeSummary: true }, new Date("2026-08-06T03:00:00Z"));
  assert.deepEqual(payload.summary.today_seconds, 300);
  assert.equal(payload.summary.streak, 2);
  assert.equal(payload.summary.heatmap.length, 365);
  assert.deepEqual(payload.summary.heatmap.at(-1), { date: "2026-08-06", seconds: 300 });
  assert.match(client.calls[1].text, /status = 'completed'/);
  assert.match(client.calls[2].text, /Asia\/Tokyo/);
});

test("focus start validates input and owner-scopes optional Task and Channel before insert", async () => {
  const created = { ...session, id: "12", status: "running", paused_seconds: 0 };
  const client = clientWith([[], [], [{ id: "3" }], [{ id: "8" }], [{ id: "12" }], [created], []]);
  const payload = await createFocusSession(client, "7", { planned_seconds: 1500, channel_id: "3", task_id: "8" });
  assert.equal(payload.data.id, "12");
  assert.deepEqual(client.calls[0], { text: "BEGIN", values: undefined });
  assert.match(client.calls[1].text, /status IN \('running', 'paused'\)/);
  assert.match(client.calls[2].text, /channel_memberships/);
  assert.match(client.calls[3].text, /tasks WHERE id = \$1::bigint AND user_id = \$2::bigint/);
  assert.match(client.calls[4].text, /INSERT INTO focus_sessions/);
  assert.equal(client.calls.at(-1).text, "COMMIT");

  await assert.rejects(createFocusSession(clientWith([]), "7", { planned_seconds: 299 }), FocusSessionValidationError);
  await assert.rejects(createFocusSession(clientWith([]), "7", { planned_seconds: null }), FocusSessionValidationError);
});

test("focus start reports an existing or concurrently inserted active session consistently", async () => {
  await assert.rejects(createFocusSession(clientWith([[], [{ id: "4" }], []]), "7", {}), FocusSessionActiveConflictError);
  const concurrent = clientWith([[], []]);
  concurrent.query = async function (text, values) {
    this.calls.push({ text, values });
    if (text.includes("INSERT INTO")) throw Object.assign(new Error("unique"), { code: "23505" });
    return { rows: [] };
  };
  await assert.rejects(createFocusSession(concurrent, "7", {}), FocusSessionActiveConflictError);
  assert.equal(concurrent.calls.at(-1).text, "ROLLBACK");
});

test("focus transitions lock ownership, remain idempotent, and preserve elapsed-time SQL", async () => {
  const paused = { ...session, status: "paused", paused_at: new Date("2026-08-06T00:02:30Z") };
  const pauseClient = clientWith([[], [session], [], [paused], []]);
  assert.equal((await transitionFocusSession(pauseClient, "7", "11", "pause")).data.status, "paused");
  assert.match(pauseClient.calls[2].text, /status = 'paused', paused_at = CURRENT_TIMESTAMP/);

  const completeClient = clientWith([[], [paused], [], [{ ...paused, status: "completed", duration_seconds: 120 }], []]);
  await transitionFocusSession(completeClient, "7", "11", "complete");
  assert.match(completeClient.calls[2].text, /LEAST\(planned_seconds/);
  assert.match(completeClient.calls[2].text, /CASE WHEN status = 'paused' THEN paused_at/);

  await assert.rejects(transitionFocusSession(clientWith([[], [], []]), "7", "99", "pause"), FocusSessionNotFoundError);
  await assert.rejects(
    transitionFocusSession(clientWith([[], [{ ...session, status: "completed" }], []]), "7", "11", "resume"),
    FocusSessionInvalidTransitionError,
  );
  const idempotent = clientWith([[], [paused], [paused], []]);
  assert.equal((await transitionFocusSession(idempotent, "7", "11", "pause")).data.channel.name, "Focus");
  assert.equal(idempotent.calls.some((call) => call.text.includes("UPDATE focus_sessions")), false);
});

test("focus lines count Unicode characters and reject non-text and overlong input", async () => {
  for (const invalid of [null, 12, {}, "📖".repeat(61)]) {
    await assert.rejects(createFocusSession(clientWith([]), "7", { intention: invalid }), FocusSessionValidationError);
    await assert.rejects(transitionFocusSession(clientWith([]), "7", "11", "complete", invalid), FocusSessionValidationError);
  }
  for (const line of ["📖".repeat(60), "   ", "a\nb"]) {
    const client = clientWith([[], [], [{ id: "3" }], [{ id: "11" }], [session], []]);
    await createFocusSession(client, "7", { channel_id: 3, intention: line });
    assert.equal(client.calls[3].values[4], line.trim().replace("\n", " ") || null);
  }
  const personal = clientWith([[], [], [{ id: "11" }], [{ ...session, channel_id: null }], []]);
  await createFocusSession(personal, "7", { intention: "Not shared" });
  assert.equal(personal.calls[2].values[4], null);
});
