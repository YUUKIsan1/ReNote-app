import assert from "node:assert/strict";
import test from "node:test";
import {
  createProject, deleteProject, ProjectBoardOrderError, ProjectForbiddenError, ProjectNotFoundError,
  ProjectValidationError, updateProject, updateProjectBoardOrder,
} from "../src/projects.ts";

test("project creation inserts the owner project and six Rails default status options atomically", async () => {
  const calls = [];
  const client = { calls, async query(text, values) {
    calls.push({ text, values });
    if (text.includes("INSERT INTO projects")) return { rows: [{ id: "3" }] };
    if (text.includes("INSERT INTO project_status_options")) return { rows: [] };
    if (text.includes("FROM projects p")) return { rows: [{
      id: 3, user_id: 7, name: "Night Ops", description: "夜間作業", outcome: "朝に完了",
      board_settings: {}, last_activity_at: new Date("2026-09-12T00:00:00Z"), role: "owner",
      active_task_count: 0, awaiting_approval_count: 0,
    }] };
    if (text.includes("SELECT status, count")) return { rows: [] };
    if (text.includes("FROM project_status_options")) return { rows: [] };
    return { rows: [] };
  } };

  const result = await createProject(client, "7", { name: " Night Ops ", description: "夜間作業", outcome: "朝に完了" });
  const projectInsert = calls.find((call) => call.text.includes("INSERT INTO projects"));
  const optionInsert = calls.find((call) => call.text.includes("INSERT INTO project_status_options"));
  assert.deepEqual(projectInsert.values, ["7", "Night Ops", "夜間作業", "朝に完了"]);
  assert.equal(optionInsert.values.length, 42);
  assert.deepEqual(optionInsert.values.slice(0, 7), ["3", "pending", "Ready", "todo", "blue", "pending", 0]);
  assert.equal(result.project.name, "Night Ops");
  assert.equal(calls[0].text, "BEGIN");
  assert.equal(calls.at(-2).text, "COMMIT");
  assert.match(calls.at(-1).text.text, /INSERT INTO product_events/);
  assert.equal(calls.at(-1).text.values[2], "project_created");
});

test("project creation rejects a blank name before INSERT", async () => {
  const calls = [];
  const client = { calls, async query(text, values) { calls.push({ text, values }); return { rows: [] }; } };
  await assert.rejects(
    createProject(client, "7", { name: "  " }),
    (error) => error instanceof ProjectValidationError && error.details.name[0] === "can't be blank",
  );
  assert.equal(calls.some((call) => call.text.includes("INSERT INTO projects")), false);
  assert.equal(calls.at(-1).text, "ROLLBACK");
});

function updateClient(project) {
  const calls = [];
  return { calls, async query(text, values) {
    calls.push({ text, values });
    if (text.includes("FOR UPDATE OF p")) return { rows: project ? [project] : [] };
    if (text.includes("UPDATE projects")) return { rows: [] };
    if (text.includes("FROM projects p")) return { rows: project ? [{
      ...project, outcome: values?.[1] ?? project.outcome, role: "owner",
      active_task_count: 0, awaiting_approval_count: 0,
    }] : [] };
    if (text.includes("SELECT status, count") || text.includes("FROM project_status_options")) return { rows: [] };
    return { rows: [] };
  } };
}

test("project update changes only supplied fields and touches project activity atomically", async () => {
  const client = updateClient({
    id: 3, user_id: 7, name: "Night Ops", description: "夜間作業", outcome: "旧成果",
    board_settings: { lane_labels: { in_motion: "進行中" } }, last_activity_at: new Date("2026-09-12T00:00:00Z"),
  });
  await updateProject(client, "7", "3", { outcome: "朝に完了" });
  const update = client.calls.find((call) => call.text.includes("UPDATE projects"));
  assert.deepEqual(update.values, ["3", "Night Ops", "夜間作業", "朝に完了", { lane_labels: { in_motion: "進行中" } }]);
  assert.match(update.text, /last_activity_at = NOW\(\)/);
  assert.equal(client.calls[0].text, "BEGIN");
  assert.equal(client.calls.at(-1).text, "COMMIT");
});

test("project update normalizes supported board lane labels", async () => {
  const client = updateClient({
    id: 3, user_id: 7, name: "Night Ops", description: "", outcome: "", board_settings: {},
    last_activity_at: new Date("2026-09-12T00:00:00Z"),
  });
  await updateProject(client, "7", "3", { board_settings: { lane_labels: {
    needs_judgment: "  確認する  ", in_motion: "😀".repeat(25), archived: "  ", unknown: "無視",
  } } });
  const update = client.calls.find((call) => call.text.includes("UPDATE projects"));
  assert.deepEqual(update.values[4], { lane_labels: { needs_judgment: "確認する", in_motion: "😀".repeat(24) } });
});

test("project update strips unsupported board setting keys like Rails strong parameters", async () => {
  const client = updateClient({ id: 3, user_id: 7, name: "Night Ops", description: "", outcome: "", board_settings: {} });
  await updateProject(client, "7", "3", { board_settings: { progress: { legacy: true } } });
  const update = client.calls.find((call) => call.text.includes("UPDATE projects"));
  assert.deepEqual(update.values[4], {});
});

test("project update rejects editors, missing projects, and blank names without UPDATE", async () => {
  const editorClient = updateClient({ id: 3, user_id: 8, name: "Night Ops", description: "", outcome: "", board_settings: {} });
  await assert.rejects(updateProject(editorClient, "7", "3", { outcome: "変更" }), ProjectForbiddenError);
  assert.equal(editorClient.calls.some((call) => call.text.includes("UPDATE projects")), false);
  assert.equal(editorClient.calls.at(-1).text, "ROLLBACK");

  const missingClient = updateClient(null);
  await assert.rejects(updateProject(missingClient, "7", "3", { outcome: "変更" }), ProjectNotFoundError);
  assert.equal(missingClient.calls.some((call) => call.text.includes("UPDATE projects")), false);

  const blankClient = updateClient({ id: 3, user_id: 7, name: "Night Ops", description: "", outcome: "", board_settings: {} });
  await assert.rejects(updateProject(blankClient, "7", "3", { name: "  " }), ProjectValidationError);
  assert.equal(blankClient.calls.some((call) => call.text.includes("UPDATE projects")), false);
});

test("project deletion detaches retained records and removes owned project dependents atomically", async () => {
  const calls = [];
  const client = { calls, async query(text, values) {
    calls.push({ text, values });
    if (text.includes("SELECT id::text FROM projects")) return { rows: [{ id: "3" }] };
    if (text.includes("DELETE FROM projects")) return { rows: [], rowCount: 1 };
    return { rows: [] };
  } };

  await deleteProject(client, "7", "3");

  assert.deepEqual(calls.map((call) => call.text.replace(/\s+/g, " ").trim()), [
    "BEGIN",
    "SELECT id::text FROM projects WHERE id = $1::bigint AND user_id = $2::bigint LIMIT 1 FOR UPDATE",
    "UPDATE tasks SET project_status_option_id = NULL WHERE project_status_option_id IN (SELECT id FROM project_status_options WHERE project_id = $1::bigint)",
    "UPDATE memos SET project_id = NULL WHERE project_id = $1::bigint",
    "UPDATE tasks SET project_id = NULL WHERE project_id = $1::bigint",
    "UPDATE documents SET project_id = NULL WHERE project_id = $1::bigint",
    "DELETE FROM project_memberships WHERE project_id = $1::bigint",
    "DELETE FROM project_invites WHERE project_id = $1::bigint",
    "DELETE FROM project_status_options WHERE project_id = $1::bigint",
    "DELETE FROM projects WHERE id = $1::bigint AND user_id = $2::bigint",
    "COMMIT",
  ]);
  assert.deepEqual(calls[1].values, ["3", "7"]);
});

test("project deletion does not depend on ai_* remnant tables", async () => {
  const calls = [];
  const client = { calls, async query(text, values) {
    calls.push({ text, values });
    if (text.includes("SELECT id::text FROM projects")) return { rows: [{ id: "3" }] };
    if (text.includes("DELETE FROM projects")) return { rows: [], rowCount: 1 };
    return { rows: [] };
  } };

  await deleteProject(client, "7", "3");

  // ai_runs/ai_memories/ai_research_intakes still reference projects in rows
  // that predate the AI removal; their foreign keys cascade deletes after the
  // compatibility migration, so the delete path must not depend on them.
  assert.equal(calls.some((call) => /ai_/.test(call.text)), false);
});

test("project deletion cannot delete a member or another user's project", async () => {
  const calls = [];
  const client = { calls, async query(text, values) { calls.push({ text, values }); return { rows: [] }; } };
  await assert.rejects(deleteProject(client, "7", "3"), ProjectNotFoundError);
  assert.equal(calls.some((call) => call.text.includes("DELETE FROM")), false);
  assert.equal(calls.at(-1).text, "ROLLBACK");
});

test("project deletion rejects a malformed id before querying project data", async () => {
  const calls = [];
  const client = { calls, async query(text, values) { calls.push({ text, values }); return { rows: [] }; } };
  await assert.rejects(deleteProject(client, "7", "invalid"), ProjectNotFoundError);
  assert.deepEqual(calls.map((call) => call.text), ["BEGIN", "ROLLBACK"]);
});

function boardOrderClient({ project = { id: "3" }, moved, candidates = [], optionId = "91" }) {
  const calls = [];
  return { calls, async query(text, values) {
    calls.push({ text, values });
    if (text.includes("SELECT p.id::text") && text.includes("FOR UPDATE OF p")) return { rows: project ? [project] : [] };
    if (text.includes("SELECT id::text, status, approved_at") && text.includes("id = $2")) return { rows: moved ? [moved] : [] };
    if (text.includes("SELECT id::text, status") && text.includes("ANY")) return { rows: candidates };
    if (text.includes("SELECT id::text FROM project_status_options")) return { rows: optionId ? [{ id: optionId }] : [] };
    if (text.includes("SET status = $2")) { moved.status = values[1]; return { rows: [] }; }
    if (text.includes("SELECT t.*")) return { rows: [{
      ...moved, id: String(moved.id), project_id: "3", project_name: "Project", title: "Moved", delegation_type: "other",
      revision_count: 0, board_position: 1, time_budget_minutes: 30, created_at: new Date("2026-09-12T00:00:00Z"),
      scheduled_at: null, labels: [], external_url: null,
      source_memo_id: null, source_memo_text: "", memo_text: null, option_id: optionId, option_key: "in_progress",
      option_name: "進行中", option_category: "in_progress", option_color: "blue", option_position: 1,
      option_canonical_status: "in_progress",
    }] };
    return { rows: [] };
  } };
}

test("project board order transitions the moved task and persists every position atomically", async () => {
  const moved = { id: "12", status: "waiting_approval", approved_at: null };
  const client = boardOrderClient({ moved, candidates: [
    { id: "11", status: "pending" }, moved, { id: "10", status: "in_progress" },
  ] });
  const result = await updateProjectBoardOrder(client, "7", "3", {
    moved_task_id: "12", target_section_key: "in_motion", task_ids: ["11", "12", "10", "12"],
  });
  const statusUpdate = client.calls.find((call) => call.text.includes("SET status = $2"));
  assert.deepEqual(statusUpdate.values, ["12", "in_progress", null, "91"]);
  const positionUpdates = client.calls.filter((call) => call.text.includes("SET board_position"));
  assert.deepEqual(positionUpdates.map((call) => call.values), [["11", 0], ["12", 1], ["10", 2]]);
  const event = client.calls.find((call) => call.text.includes("INSERT INTO task_status_events"));
  assert.deepEqual(event.values, ["12", "waiting_approval", "in_progress"]);
  assert.equal(result.task.status, "in_progress");
  assert.equal(client.calls[0].text, "BEGIN");
  assert.equal(client.calls.at(-1).text, "COMMIT");
});

test("project board order emits task_completed only when the move transitions to approved", async () => {
  const moved = { id: "12", status: "in_progress", approved_at: null };
  const client = boardOrderClient({ moved, candidates: [
    moved, { id: "11", status: "approved" },
  ] });
  await updateProjectBoardOrder(client, "7", "3", {
    moved_task_id: "12", target_section_key: "archived", task_ids: ["12", "11"],
  });
  assert.equal(client.calls.at(-2).text, "COMMIT");
  assert.match(client.calls.at(-1).text.text, /INSERT INTO product_events/);
  assert.equal(client.calls.at(-1).text.values[2], "task_completed");
  const sameLane = boardOrderClient({ moved: { id: "12", status: "approved", approved_at: null }, candidates: [{ id: "12", status: "approved" }] });
  await updateProjectBoardOrder(sameLane, "7", "3", {
    moved_task_id: "12", target_section_key: "archived", task_ids: ["12"],
  });
  assert.equal(sameLane.calls.at(-1).text, "COMMIT");
});

test("project board order keeps status when moving within the current lane", async () => {
  const moved = { id: "12", status: "pending", approved_at: null };
  const client = boardOrderClient({ moved, candidates: [moved, { id: "11", status: "in_progress" }] });
  await updateProjectBoardOrder(client, "7", "3", {
    moved_task_id: "12", target_section_key: "in_motion", task_ids: ["11", "12"],
  });
  assert.equal(client.calls.some((call) => call.text.includes("SET status = $2")), false);
  assert.equal(client.calls.some((call) => call.text.includes("INSERT INTO task_status_events")), false);
});

test("project board order rejects invalid sections, missing moved ids, foreign ids, and lane mismatches", async () => {
  const moved = { id: "12", status: "pending", approved_at: null };
  const cases = [
    [{ moved_task_id: "12", target_section_key: "unknown", task_ids: ["12"] }, "project_board_section_invalid", [moved]],
    [{ moved_task_id: "12", target_section_key: "in_motion", task_ids: ["11"] }, "project_board_order_missing_task", [moved]],
    [{ moved_task_id: "12", target_section_key: "in_motion", task_ids: ["12", "99"] }, "project_board_order_invalid", [moved]],
    [{ moved_task_id: "12", target_section_key: "in_motion", task_ids: ["12", "13"] }, "project_board_order_lane_mismatch", [moved, { id: "13", status: "approved" }]],
  ];
  for (const [input, code, candidates] of cases) {
    const client = boardOrderClient({ moved, candidates });
    await assert.rejects(updateProjectBoardOrder(client, "7", "3", input),
      (error) => error instanceof ProjectBoardOrderError && error.code === code);
    assert.equal(client.calls.some((call) => call.text.includes("UPDATE tasks")), false);
    assert.equal(client.calls.at(-1).text, "ROLLBACK");
  }
});

test("Project completion accepts booleans only and rejects invalid values before UPDATE", async () => {
  for (const completed of [null, "false", "true", 0, 1, [], {}]) {
    const client = updateClient({ id: 3, user_id: 7, name: "Project", description: "", outcome: "", board_settings: {} });
    await assert.rejects(updateProject(client, "7", "3", { completed }), ProjectValidationError);
    assert.equal(client.calls.some(c => c.text.includes("UPDATE projects")), false);
    assert.equal(client.calls.at(-1).text, "ROLLBACK");
  }
});

test("Project completion and reopening use the existing owner-only authorization", async () => {
  for (const completed of [true, false]) {
    for (const [row, expected] of [[{ id: 3, user_id: 8 }, ProjectForbiddenError], [null, ProjectNotFoundError]]) {
      const client = updateClient(row);
      await assert.rejects(updateProject(client, "7", "3", { completed }), expected);
      assert.equal(client.calls.some(c => c.text.includes("UPDATE projects")), false);
    }
  }
});

for (const [completed, completed_at] of [[true, new Date("2026-11-22T10:00:00Z")], [false, null]]) {
  test(`completion-only ${completed} replay does not UPDATE or touch activity`, async () => {
    const client = updateClient({ id: 3, user_id: 7, name: "Project", description: "", outcome: "", board_settings: {}, completed_at });
    const result = await updateProject(client, "7", "3", { completed });
    assert.equal(client.calls.some(c => c.text.includes("UPDATE projects")), false);
    assert.equal(result.project.completed_at, completed ? "2026-11-22T10:00:00Z" : null);
    assert.equal(client.calls[0].text, "BEGIN");
    assert.equal(client.calls.at(-1).text, "COMMIT");
  });
}

test("unchanged completion with other edits still persists those edits", async () => {
  const client = updateClient({ id: 3, user_id: 7, name: "Project", description: "", outcome: "", board_settings: {}, completed_at: null });
  await updateProject(client, "7", "3", { completed: false, outcome: "更新する成果" });
  const update = client.calls.find(c => c.text.includes("UPDATE projects"));
  assert.ok(update);
  assert.equal(update.values[3], "更新する成果");
});

test("Project delete rolls back instead of reporting success when DELETE affects no row", async () => {
  const calls = [];
  const client = { async query(text, values) {
    calls.push({ text, values });
    if (text.includes("SELECT id::text FROM projects")) return { rows: [{ id: "3" }] };
    return { rows: [], rowCount: 0 };
  } };
  await assert.rejects(deleteProject(client, "7", "3"), ProjectNotFoundError);
  assert.equal(calls.at(-1).text, "ROLLBACK");
  assert.equal(calls.some(c => c.text === "COMMIT"), false);
});
