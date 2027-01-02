import assert from "node:assert/strict";
import test from "node:test";
import { createMemo, delegateMemo, deleteMemo, MemoNotFoundError, queryMemoShow, queryMemos, updateMemo } from "../src/memos.ts";

function clientWith(rows) {
  const calls = [];
  return { calls, async query(text, values) { calls.push({ text, values }); return { rows: rows.shift() ?? [] }; } };
}

const row = {
  id: 9, memo_text: "メモ", status: "stored", created_at: new Date("2026-09-18T00:00:00Z"),
  project_name: "Project", project_id: 5, ai_suggestion: {}, user_id: 7, username: "demo_user", public_id: "rn_abcdefghij",
  display_name: "Demo", personally_visible: true,
  channels: [{ id: 2, name: "Focus", slug: "focus", color: "indigo" }],
};

test("memo index binds personal visibility, escaped search, order, and limit", async () => {
  const client = clientWith([[row]]);
  const payload = await queryMemos(client, "7", { q: "50%_", limit: 2 });
  assert.deepEqual(client.calls[0].values, ["7", "50\\%\\_", 2]);
  assert.match(client.calls[0].text, /m\.user_id = \$1::bigint OR EXISTS/);
  assert.match(client.calls[0].text, /ORDER BY m\.created_at DESC/);
  assert.deepEqual(payload.memos[0], {
    id: "9", memo_text: "メモ", status: "stored", created_at: "2026-09-18T00:00:00Z",
    project_name: "Project", project_id: "5", ai_suggestion: null, is_shared: false, can_comment: true,
    owner: { id: "7", username: "demo_user", public_id: "rn_abcdefghij", display_name: "Demo", initials: "DE" },
    channels: row.channels,
  });
});

test("channel-only memo detail hides private fields", async () => {
  const client = clientWith([[{ ...row, user_id: 8, personally_visible: false, ai_suggestion: { secret: true } }]]);
  const payload = await queryMemoShow(client, "7", "9");
  assert.match(client.calls[0].text, /mc\.source IN \('user', 'ai_approved'\)/);
  assert.deepEqual(payload.memo.project_name, null);
  assert.deepEqual(payload.memo.project_id, null);
  assert.deepEqual(payload.memo.ai_suggestion, null);
  assert.equal(payload.memo.is_shared, true);
  assert.equal(payload.memo.can_comment, false);
});

test("missing or inaccessible memo detail is not found", async () => {
  await assert.rejects(queryMemoShow(clientWith([[]]), "7", "9"), MemoNotFoundError);
});

test("quick memo create is transactional and owner-scopes project and channels", async () => {
  const client = clientWith([[], [{ id: "12" }], [], [], [row], []]);
  const payload = await createMemo(client, "7", { memo_text: " new memo ", channel_ids: ["2"] });
  assert.deepEqual(client.calls.map((call) => (typeof call.text === "string" ? call.text : call.text.text).trim().split(/\s+/).slice(0, 3).join(" ")), ["BEGIN", "INSERT INTO memos", "INSERT INTO memo_channels", "COMMIT", "SELECT m.id, m.memo_text,", "INSERT INTO product_events"]);
  assert.equal(payload.memo.id, "9");
});

test("quick memo create completes even when the telemetry insert fails", async () => {
  const calls = [];
  const client = {
    calls,
    async query(text, values) {
      calls.push({ text, values });
      if ((typeof text === "string" ? text : text.text).includes("product_events")) throw new Error("telemetry timeout");
      if (typeof text === "string" && text.startsWith("INSERT INTO memos")) return { rows: [{ id: "12" }] };
      if (typeof text === "string" && text.includes("SELECT m.id, m.memo_text")) return { rows: [row] };
      return { rows: [] };
    },
  };
  const payload = await createMemo(client, "7", { memo_text: "resilient" });
  assert.equal(payload.memo.id, "9");
  assert.equal(calls.at(-2).text.startsWith("SELECT"), true);
  assert.match(calls.at(-1).text.text, /INSERT INTO product_events/);
});

test("memo update changes only an owned memo and keeps project_id when omitted", async () => {
  const client = clientWith([[], [{ id: "9" }], [{ id: 9 }], [row], []]);
  await updateMemo(client, "7", "9", { memo_text: "updated" });
  assert.match(client.calls[2].text, /WHERE id = \$1::bigint AND user_id = \$2::bigint/);
  assert.match(client.calls[2].text, /CASE WHEN \$4::boolean THEN \$5::bigint ELSE project_id END/);
  assert.deepEqual(client.calls[2].values, ["9", "7", "updated", false, null]);
});

test("memo update can attach an owned project without clearing omitted fields", async () => {
  const client = clientWith([[{ id: 3 }], [], [{ id: "9" }], [{ id: 9 }], [row], []]);
  await updateMemo(client, "7", "9", { memo_text: "updated", project_id: "3" });
  assert.deepEqual(client.calls[0].values, ["3", "7"]);
  assert.deepEqual(client.calls[3].values, ["9", "7", "updated", true, "3"]);
});

test("memo delete locks ownership before removing Rails-dependent records", async () => {
  const client = clientWith([[], [{ id: 9 }], [], [], [], [], [], [], []]);
  await deleteMemo(client, "7", "9");
  assert.deepEqual(client.calls.map((call) => call.text.trim().split(/\s+/).slice(0, 3).join(" ")), [
    "BEGIN",
    "SELECT id, protection_enabled",
    "UPDATE tasks SET",
    "DELETE FROM memo_channels",
    "DELETE FROM channel_suggestion_rejections",
    "DELETE FROM memo_comments",
    "DELETE FROM memo_shares",
    "DELETE FROM memos",
    "COMMIT",
  ]);
  assert.deepEqual(client.calls[1].values, ["9", "7"]);
});

test("memo delete rejects inaccessible ids before touching related records", async () => {
  const client = clientWith([[], []]);
  await assert.rejects(deleteMemo(client, "7", "9"), MemoNotFoundError);
  assert.deepEqual(client.calls.map((call) => call.text.trim()), [
    "BEGIN",
    "SELECT id, protection_enabled FROM memos WHERE id = $1::bigint AND user_id = $2::bigint FOR UPDATE",
    "ROLLBACK",
  ]);
});

test("memo delete rolls back when dependent cleanup fails", async () => {
  const calls = [];
  const client = {
    calls,
    async query(text, values) {
      calls.push({ text, values });
      if (text.startsWith("SELECT id, protection_enabled FROM memos")) return { rows: [{ id: 9 }] };
      if (text.startsWith("DELETE FROM memo_comments")) throw new Error("cleanup failed");
      return { rows: [] };
    },
  };
  await assert.rejects(deleteMemo(client, "7", "9"), /cleanup failed/);
  assert.equal(client.calls.at(-1).text, "ROLLBACK");
  assert.equal(client.calls.some((call) => call.text.startsWith("DELETE FROM memos")), false);
});

test("memo delegate creates a waiting approval task and accepts the owned memo atomically", async () => {
  const calls = [];
  const client = { calls, async query(text, values) {
    calls.push({ text, values });
    if (text.includes("FROM memos") && text.includes("FOR UPDATE")) return { rows: [{
      id: "9", memo_text: "競合を整理", project_id: "3", ai_suggestion: {},
    }] };
    if (text.includes("FROM users") && text.includes("FOR UPDATE")) return { rows: [{ plan: "pro", task_usage_count: 2, period_current: true }] };
    if (text.includes("FROM project_status_options")) return { rows: [{ id: "21" }] };
    if (text.includes("INSERT INTO tasks")) return { rows: [{ id: "12" }] };
    if (text.startsWith("UPDATE memos")) return { rows: [{ id: "9" }] };
    if (text.includes("SELECT m.id, m.memo_text")) return { rows: [{ ...row, id: 9, memo_text: "競合を整理", status: "accepted" }] };
    return { rows: [] };
  } };
  const payload = await delegateMemo(client, "7", "9");
  assert.deepEqual(payload.task, { id: "12", title: "競合を整理", status: "waiting_approval" });
  const inserted = calls.find((call) => call.text.includes("INSERT INTO tasks"));
  assert.equal(inserted.values.includes("9"), true);
  assert.equal(inserted.values.includes("3"), true);
  assert.equal(inserted.values.includes("waiting_approval"), true);
  assert.equal(calls.some((call) => call.text.includes("task_usage_count = task_usage_count + 1")), true);
  assert.equal(calls.at(-3).text, "COMMIT");
  assert.match(calls.at(-2).text.text, /INSERT INTO product_events/);
  assert.match(calls.at(-1).text.text, /INSERT INTO product_events/);
  assert.equal(calls.at(-2).text.values[2], "next_action_set");
  assert.equal(calls.at(-1).text.values[2], "memo_connected");
});

test("memo delegate creates a task even when monthly usage is already high", async () => {
  const calls = [];
  const client = { calls, async query(text, values) {
    calls.push({ text, values });
    if (text.includes("FROM memos") && text.includes("FOR UPDATE")) return { rows: [{
      id: "9", memo_text: "上限", project_id: null, ai_suggestion: {},
    }] };
    if (text.includes("FROM users") && text.includes("FOR UPDATE")) return { rows: [{ task_usage_count: 5, period_current: true }] };
    if (text.includes("INSERT INTO tasks")) return { rows: [{ id: "12" }] };
    if (text.startsWith("UPDATE memos")) return { rows: [{ id: "9" }] };
    if (text.includes("SELECT m.id, m.memo_text")) return { rows: [{ ...row, id: 9, memo_text: "上限", status: "accepted" }] };
    return { rows: [] };
  } };
  const payload = await delegateMemo(client, "7", "9");
  assert.equal(payload.task.id, "12");
  assert.equal(calls.some((call) => call.text.includes("INSERT INTO tasks")), true);
  assert.equal(calls.some((call) => call.text.includes("task_usage_count = task_usage_count + 1")), true);
  assert.equal(calls.at(-3).text, "COMMIT");
  assert.equal(calls.at(-2).text.values[2], "next_action_set");
  assert.equal(calls.at(-1).text.values[2], "memo_connected");
});

test("memo delegate rejects missing or foreign memos before locking task usage", async () => {
  const client = clientWith([[], [], []]);
  await assert.rejects(delegateMemo(client, "7", "9"), MemoNotFoundError);
  assert.equal(client.calls.some((call) => call.text.includes("FROM users")), false);
  assert.equal(client.calls.at(-1).text, "ROLLBACK");
});

test("personal memo pages keep microseconds and use ID to resolve ties", async () => {
  const stamp = "2026-09-18T00:00:00.123456Z";
  const client = clientWith([[{ ...row, cursor_created_at: stamp }, { ...row, id: 8 }], [{ ...row, id: 8 }]]);
  const first = await queryMemos(client, "7", { limit: 1, quick: true, q: "50%" });
  assert.equal(first.memos.length, 1);
  const { decodeCursor } = await import("../src/cursor.ts");
  const cursor = decodeCursor(first.next_cursor);
  assert.deepEqual(cursor, { timestamp: stamp, id: "9" });
  const last = await queryMemos(client, "7", { limit: 1, quick: true, cursor, q: "50%" });
  assert.equal(last.memos[0].id, "8");
  assert.equal(last.next_cursor, null);
  const { text, values } = client.calls[1];
  assert.match(text, /m[.]user_id = [$]1::bigint AND m[.]status = 'stored'/);
  assert.match(text, /ORDER BY m[.]created_at DESC, m[.]id DESC/);
  assert.match(text, /[(]m[.]created_at, m[.]id[)] </);
  assert.match(text, /protection_label/);
  assert.doesNotMatch(text, /p[.]name ILIKE/);
  assert.deepEqual(values.slice(-2), [stamp, "9"]);
});

test("legacy unpaged memo clients can still filter the 51st row locally", async () => {
  const rows = Array.from({ length: 51 }, (_, i) => ({ ...row, id: 100 - i,
    memo_text: i === 50 ? "旧画面の検索結果" : "recent", cursor_created_at: "2026-12-27T01:02:03.123456Z" }));
  const client = clientWith([rows, rows]);
  const legacy = await queryMemos(client, "7", {});
  assert.equal(legacy.memos.filter(m => m.memo_text.includes("検索結果")).length, 1);
  assert.equal(client.calls[0].values[2], null);
  const quick = await queryMemos(client, "7", { quick: true });
  assert.equal(quick.memos.length, 50);
  assert.ok(quick.next_cursor);
});
