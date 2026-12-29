import assert from "node:assert/strict";
import test from "node:test";
import { decodeCursor, PostgresProjectReader } from "../src/projects.ts";

function clientWith(rowsByQuery) {
  const calls = [];
  return {
    calls,
    async query(text, values) {
      calls.push({ text, values });
      return { rows: rowsByQuery.shift() ?? [] };
    },
  };
}

const project = {
  id: 1, user_id: 7, name: "Project", description: "", outcome: "", board_settings: {}, completed_at: null,
  last_activity_at: new Date("2026-09-10T00:00:00Z"), created_at: new Date("2026-09-01T00:00:00Z"),
  role: "editor", active_task_count: "2", awaiting_approval_count: "1",
  ready_task_count: "1", blocked_task_count: "1", ready_to_publish_count: "3",
  total_task_count: "6", completed_task_count: "2", nearest_scheduled_at: new Date("2026-11-23T03:00:00Z"),
};

test("project list keeps visibility/escaped search values bound and emits editor role", async () => {
  const client = clientWith([[project]]);
  const payload = await new PostgresProjectReader(client, "7").list({ q: "100% roadmap", limit: 2 });

  assert.deepEqual(client.calls[0].values, ["7", "100\\% roadmap", 2]);
  assert.match(client.calls[0].text, /project_memberships/);
  assert.deepEqual(payload.projects[0], {
    id: "1", name: "Project", description: "", outcome: "", board_settings: { lane_labels: {} },
    active_task_count: 2, awaiting_approval_count: 1, ready_task_count: 1, blocked_task_count: 1,
    total_task_count: 6, completed_task_count: 2, nearest_scheduled_at: "2026-11-23T03:00:00Z",
    ready_to_publish_count: 3, last_activity_at: "2026-09-10T00:00:00Z",
    created_at: "2026-09-01T00:00:00Z", completed_at: null, role: "editor", can_manage_invite: false,
  });
});

test("project list computes switcher badge counts like the Rails serializer", async () => {
  const client = clientWith([[project]]);
  await new PostgresProjectReader(client, "7").list({});

  const sql = client.calls[0].text;
  assert.match(sql, /FILTER \(WHERE t\.status = 'pending'\) AS ready_task_count/);
  assert.match(sql, /FILTER \(WHERE t\.status = 'failed'\) AS blocked_task_count/);
  assert.match(sql, /document_kind = 'post' AND d\.publication_status <> 'published'\) AS ready_to_publish_count/);
  assert.match(sql, /d\.user_id = \$1/);
});

test("project list aggregates progress and only unfinished deadlines in its existing query", async () => {
  const client = clientWith([[{ ...project, total_task_count: "0", completed_task_count: "0", nearest_scheduled_at: null }]]);
  const payload = await new PostgresProjectReader(client, "7").list({});
  assert.equal(client.calls.length, 1);
  assert.match(client.calls[0].text, /count\(t\.id\) AS total_task_count/);
  assert.match(client.calls[0].text, /count\(t\.id\) FILTER \(WHERE t\.status = 'approved'\) AS completed_task_count/);
  assert.match(client.calls[0].text, /min\(t\.scheduled_at\) FILTER \(WHERE t\.status <> 'approved'\) AS nearest_scheduled_at/);
  assert.match(client.calls[0].text, /CURRENT_TIMESTAMP AS _read_at/);
  assert.equal(payload.projects[0].total_task_count, 0);
  assert.equal(payload.projects[0].completed_task_count, 0);
  assert.equal(payload.projects[0].nearest_scheduled_at, null);
  assert.equal(Object.hasOwn(payload.projects[0], "_read_at"), false);
});

test("project list trims search and escapes SQL wildcard characters like Rails", async () => {
  const client = clientWith([[]]);
  await new PostgresProjectReader(client, "7").list({ q: " 100%_roadmap " });

  assert.deepEqual(client.calls[0].values, ["7", "100\\%\\_roadmap", 2147483647]);
});

test("task reads use limit plus one, stable cursor, and ordered story events", async () => {
  const createdAt = new Date("2026-09-10T00:00:00Z");
  const task = (id) => ({
    id, title: `Task ${id}`, status: "pending", delegation_type: "other", revision_count: 0,
    board_position: 0, time_budget_minutes: 30, created_at: createdAt, scheduled_at: null, approved_at: null,
    project_id: 1, project_name: "Project", labels: [], external_url: null,
    cursor_created_at: "2026-09-10T00:00:00.123456Z",
    source_memo_id: null, source_memo_text: "",
    option_id: null,
  });
  const client = clientWith([
    [project], [task(11), task(10), task(9)],
    [{ id: 31, task_id: 10, event_type: "status_changed", from_status: "pending", to_status: "in_progress", created_at: createdAt }],
    [],
  ]);
  const payload = await new PostgresProjectReader(client, "7").tasks("1", {
    status: "pending", limit: 2, story: true,
  });

  assert.deepEqual(client.calls[1].values, ["1", "pending", null, null, null, null, 3, "7"]);
  assert.deepEqual(payload.tasks.map((item) => item.id), ["11", "10"]);
  assert.deepEqual(payload.tasks[0].status_events, []);
  assert.equal(payload.tasks[1].status_events[0].id, "31");
  assert.deepEqual(decodeCursor(payload.next_cursor), { timestamp: "2026-09-10T00:00:00.123456Z", id: "10" });
});

test("board settings keep lane labels and drop progress keys", async () => {
  const labeled = {
    ...project,
    board_settings: {
      lane_labels: {
        needs_judgment: "確認",
        ready: "ignored",
        in_motion: "  実行  ",
      },
    },
  };
  const client = clientWith([[labeled]]);
  const payload = await new PostgresProjectReader(client, "7").list({});
  assert.deepEqual(payload.projects[0].board_settings, {
    lane_labels: { needs_judgment: "確認", in_motion: "実行" },
  });
});

test("inbox groups tasks, binds current-user production, and omits status events", async () => {
  const createdAt = new Date("2026-09-10T00:00:00Z");
  const task = (id, status, board_position = 0) => ({
    id, title: `Task ${id}`, status, delegation_type: "other", revision_count: 0,
    board_position, time_budget_minutes: 30, created_at: createdAt, scheduled_at: null, approved_at: null,
    project_id: 1, project_name: "Project", labels: [], external_url: null,
    source_memo_id: null, source_memo_text: "",
    option_id: null,
  });
  const labeled = {
    ...project,
    outcome: "North star",
    role: "owner",
    board_settings: {
      lane_labels: {
        needs_judgment: "確認",
        in_motion: "実行",
        archived: "記録",
        ready: "ignored",
      },
    },
  };
  const client = clientWith([
    [labeled],
    [
      task(21, "waiting_approval", 0),
      task(22, "in_progress", 0),
      task(23, "pending", 1),
      task(24, "failed", 2),
      task(25, "revising", 1),
      task(26, "approved", 0),
    ],
    [
      { category: "drafts", count: "1" },
      { category: "review_waiting", count: "1" },
      { category: "ready_to_publish", count: "1" },
      { category: "published", count: "1" },
    ],
    [{ option_id: 2, option_key: "ready", option_name: "Ready", option_category: "todo",
      option_color: "gray", option_position: 0, option_canonical_status: "pending" }],
  ]);
  const payload = await new PostgresProjectReader(client, "7").inbox("1");

  assert.deepEqual(client.calls[0].values, ["7", "1"]);
  assert.match(client.calls[0].text, /project_memberships/);
  assert.deepEqual(client.calls[1].values, ["1", "7"]);
  assert.match(client.calls[1].text, /ORDER BY t\.board_position ASC, t\.created_at DESC/);
  assert.doesNotMatch(client.calls.map((call) => call.text).join("\n"), /task_status_events/);
  assert.deepEqual(client.calls[2].values, ["7", "1"]);
  assert.match(client.calls[2].text, /FROM documents d LEFT JOIN tasks t ON t\.id = d\.source_task_id AND t\.user_id = d\.user_id/);
  assert.match(client.calls[2].text, /t\.project_id IS NOT DISTINCT FROM d\.project_id/);
  assert.match(client.calls[2].text, /WHERE d\.user_id = \$1 AND d\.project_id = \$2/);
  assert.match(client.calls[2].text, /d\.publication_status = 'published'/);
  assert.match(client.calls[2].text, /d\.document_kind = 'post'/);
  assert.match(client.calls[2].text, /t\.status IN \('waiting_approval', 'revising'\)/);
  assert.deepEqual(Object.keys(payload.project), [
    "id", "name", "outcome", "board_settings", "role", "can_manage_invite", "status_options",
  ]);
  assert.equal(payload.project.outcome, "North star");
  assert.equal(payload.project.can_manage_invite, true);
  assert.deepEqual(payload.project.board_settings, {
    lane_labels: { needs_judgment: "確認", in_motion: "実行", archived: "記録" },
  });
  assert.deepEqual(payload.sections.map((section) => section.key), ["needs_judgment", "in_motion", "archived"]);
  assert.deepEqual(payload.sections.map((section) => section.label), ["確認", "実行", "記録"]);
  assert.deepEqual(payload.sections[0].tasks.map((item) => item.id), ["21", "25"]);
  assert.deepEqual(payload.sections[1].tasks.map((item) => item.id), ["22", "23", "24"]);
  assert.deepEqual(payload.sections[2].tasks.map((item) => item.id), ["26"]);
  assert.equal("status_events" in payload.sections[0].tasks[0], false);
  assert.deepEqual(payload.progress, {
    tasks: { remaining: 5, ready: 1, in_progress: 2, blocked: 1, close_waiting: 1, completed: 1 },
    production: { drafts: 1, review_waiting: 1, ready_to_publish: 1, published: 1 },
  });
});

test("inbox uses default lane labels and zero-fills missing production keys", async () => {
  const client = clientWith([[project], [], [], []]);
  const payload = await new PostgresProjectReader(client, "7").inbox("1");
  assert.deepEqual(payload.sections.map((section) => section.label), ["要判断", "進行中", "保管済み"]);
  assert.deepEqual(payload.progress, {
    tasks: { remaining: 0, ready: 0, in_progress: 0, blocked: 0, close_waiting: 0, completed: 0 },
    production: { drafts: 0, review_waiting: 0, ready_to_publish: 0, published: 0 },
  });
});

test("inbox hides projects that are not visible", async () => {
  const client = clientWith([[]]);
  await assert.rejects(
    () => new PostgresProjectReader(client, "7").inbox("99"),
    (error) => error.name === "ProjectNotFoundError" || error.constructor.name === "ProjectNotFoundError",
  );
  assert.equal(client.calls.length, 1);
});

test("global inbox returns the current user's needs-judgment tasks newest first", async () => {
  const createdAt = new Date("2026-09-10T00:00:00Z");
  const task = (id, status, extra = {}) => ({
    id, title: `Task ${id}`, status, delegation_type: "other", revision_count: 0,
    board_position: 0, time_budget_minutes: 30, created_at: createdAt, scheduled_at: null, approved_at: null,
    project_id: extra.project_id ?? 1, project_name: extra.project_name ?? "Project", labels: [],
    external_url: null,
    source_memo_id: null, source_memo_text: "", option_id: null,
  });
  const client = clientWith([[
    task(32, "revising", { project_id: 2, project_name: "個人メモ" }),
    task(31, "waiting_approval", { project_id: 1, project_name: "ReNote β" }),
  ]]);
  const payload = await new PostgresProjectReader(client, "7").globalInbox();

  assert.deepEqual(client.calls[0].values, ["7"]);
  assert.match(client.calls[0].text, /t\.user_id = \$1/);
  assert.match(client.calls[0].text, /t\.status IN \('waiting_approval', 'revising'\)/);
  assert.match(client.calls[0].text, /ORDER BY t\.created_at DESC/);
  assert.doesNotMatch(client.calls[0].text, /project_memberships/);
  assert.doesNotMatch(client.calls[0].text, /task_status_events/);
  assert.deepEqual(payload.section, { key: "needs_judgment", label: "要判断" });
  assert.deepEqual(payload.tasks.map((item) => item.id), ["32", "31"]);
  assert.deepEqual(payload.tasks.map((item) => item.project_name), ["個人メモ", "ReNote β"]);
  assert.equal("status_events" in payload.tasks[0], false);
  assert.equal("sections" in payload, false);
});

test("global inbox keeps the section envelope when there are no tasks", async () => {
  const client = clientWith([[]]);
  const payload = await new PostgresProjectReader(client, "7").globalInbox();
  assert.deepEqual(payload, {
    section: { key: "needs_judgment", label: "要判断" },
    tasks: [],
  });
});

test("cursor requires a positive id and an ISO 8601 timestamp", () => {
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  assert.equal(decodeCursor(encode(["2026-09-10", "1"])), undefined);
  assert.equal(decodeCursor(encode(["2026-09-10T00:00:00Z", "0"])), undefined);
  assert.deepEqual(decodeCursor(encode(["2026-09-10T00:00:00Z", "1"])), {
    timestamp: "2026-09-10T00:00:00Z", id: "1",
  });
});

for (const completed_at of [null, new Date("2026-11-22T10:00:00Z")]) {
  test(`project list/show serialize explicit completion ${completed_at === null ? "null" : "timestamp"}`, async () => {
    const client = clientWith([[{ ...project, completed_at }], [{ ...project, completed_at }], [], []]);
    const reader = new PostgresProjectReader(client, "7");
    assert.equal((await reader.list({})).projects[0].completed_at, completed_at === null ? null : "2026-11-22T10:00:00Z");
    assert.equal((await reader.show("1")).project.completed_at, completed_at === null ? null : "2026-11-22T10:00:00Z");
  });
}

test("pre-SQL Project list/show omit completed_at instead of inventing null", async () => {
  const legacy = { ...project };
  delete legacy.completed_at;
  const client = clientWith([[legacy], [legacy], [], []]);
  const reader = new PostgresProjectReader(client, "7");
  assert.equal(Object.hasOwn((await reader.list({})).projects[0], "completed_at"), false);
  assert.equal(Object.hasOwn((await reader.show("1")).project, "completed_at"), false);
});

const timelineTask = (id) => ({ id, project_id: 1, title: "Protected task", status: "pending", scheduled_at: new Date("2026-12-28T16:45:00Z"), approved_at: null, option_id: null, description: "body-marker", source_memo_text: "memo-marker" });
test("timeline returns explicit minimal fields and scopes both queries to owner or membership", async () => {
  const client = clientWith([[{ ...project, has_completed_at: true }],[timelineTask(12)]]);
  const payload = await new PostgresProjectReader(client,"7").timeline();
  assert.deepEqual(payload.projects,[{id:"1",name:"Project",role:"editor",completed_at:null,total_task_count:6,completed_task_count:2}]);
  assert.deepEqual(payload.tasks,[{id:"12",project_id:"1",title:"Protected task",status:"pending",status_option:null,scheduled_at:"2026-12-28T16:45:00.000Z",approved_at:null}]);
  assert.equal(payload.truncated,false);
  for(const call of client.calls){
    assert.match(call.text,/project_memberships/); assert.match(call.text,/p\.user_id = \$1/); assert.match(call.text,/CURRENT_TIMESTAMP AS _read_at/);
    assert.equal(call.values[0],"7");
  }
  assert.doesNotMatch(client.calls[1].text,/source_memo|description/);
  assert.doesNotMatch(JSON.stringify(payload),/memo-marker|body-marker/);
});
test("timeline caps Tasks explicitly without capping Project aggregate counts", async () => {
  const client=clientWith([[{...project,total_task_count:"2001"}],Array.from({length:2001},(_,i)=>timelineTask(i+1))]);
  const payload=await new PostgresProjectReader(client,"7").timeline();
  assert.equal(payload.tasks.length,2000);assert.equal(payload.truncated,true);assert.equal(payload.projects[0].total_task_count,2001);
  assert.deepEqual(client.calls[1].values,["7",2001]);
});

test("mobile project totals and nearest deadline do not depend on loaded pages", async () => {
  for (const role of ["owner", "editor"]) {
    const client = clientWith([[{ ...project, role, document_count: "41" }], [], []]);
    const response = await new PostgresProjectReader(client, "7").show("1");
    assert.equal(response.project.document_count, role === "owner" ? 41 : null);
    assert.equal(response.project.nearest_scheduled_at, "2026-11-23T03:00:00Z");
    assert.match(client.calls[0].text, /d[.]document_kind = 'knowledge'.*d[.]closed_at IS NULL/);
  }
});

test("mobile project scopes filter before pagination without repeating totals", async () => {
  for (const [scope, expected] of [["active", /t[.]status <> 'approved'/], ["next", /in_progress.*revising.*scheduled_at ASC NULLS LAST/], ["references", /external_url IS NOT NULL/]]) {
    const client = clientWith([[project], [], []]);
    await new PostgresProjectReader(client, "7").tasks("1", { limit: 20, scope });
    assert.match(client.calls[0].text, /project_memberships/);
    assert.doesNotMatch(client.calls[0].text, /count[(]/i);
    assert.match(client.calls[1].text, expected);
  }
});
