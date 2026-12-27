import assert from "node:assert/strict";
import test from "node:test";
import {
  approveTask, createTask, deleteTask, partialApproveTask, reviseTask, TaskNotFoundError, TaskNotWaitingApprovalError, TaskRequestError,
  TaskRevisionNoteRequiredError, TaskSectionRevisionRequiredError, TaskStatusInvalidError, TaskStatusOptionInvalidError, TaskValidationError, transitionTask, updateTask,
} from "../src/tasks.ts";

test("task deletion detaches Rails dependents before deleting atomically", async () => {
  const client = transitionClient({ locked: { id: 10, status: "pending", project_id: 1, project_status_option_id: 20 } });
  await deleteTask(client, "7", "10");
  const statements = client.calls.map((call) => call.text);
  const ownership = client.calls.find((call) => call.text.includes("FROM tasks t") && call.text.includes("FOR UPDATE"));
  assert.match(ownership.text, /t\.user_id = \$1::bigint/);
  assert.match(ownership.text, /project_memberships/);
  assert.equal(statements.some((text) => text.includes("UPDATE documents")), true);
  assert.equal(statements.some((text) => text.includes("UPDATE focus_sessions")), true);
  assert.equal(statements.some((text) => text.includes("DELETE FROM task_status_events")), true);
  assert.equal(statements.some((text) => text.includes("DELETE FROM tasks")), true);
  assert.equal(client.calls.at(-1).text, "COMMIT");
});

test("task deletion hides an inaccessible task behind not found and rolls back", async () => {
  const calls = [];
  const client = { calls, async query(text, values) {
    calls.push({ text, values });
    if (text.includes("FROM tasks t") && text.includes("FOR UPDATE")) return { rows: [] };
    return { rows: [] };
  } };

  await assert.rejects(deleteTask(client, "7", "10"), TaskNotFoundError);
  assert.equal(calls[0].text, "BEGIN");
  assert.match(calls[1].text, /project_memberships/);
  assert.deepEqual(calls[1].values, ["7", "10"]);
  assert.equal(calls[2].text, "ROLLBACK");
  assert.equal(calls.length, 3);
});

test("task update compares the original project under the row lock before applying changes", async () => {
  const client = transitionClient({ locked: { id: 10, status: "pending", project_id: 2 } });
  await assert.rejects(updateTask(client, "7", "10", { expected_project_id: "1", scheduled_at: "" }), TaskNotFoundError);
  assert.match(client.calls[1].text, /FOR UPDATE/);
  assert.equal(client.calls.at(-1).text, "ROLLBACK");
  assert.ok(!client.calls.some(call => call.text.includes("UPDATE tasks")));
});

test("task update never silently drops a malformed project precondition", async () => {
  for (const expected_project_id of [null, "", 1, "0", ["1"], "1.0", "x"]) {
    const client = transitionClient({ locked: { id: 10, status: "pending", project_id: 1 } });
    await assert.rejects(updateTask(client, "7", "10", { expected_project_id, scheduled_at: "" }), TaskRequestError);
    assert.ok(!client.calls.some(call => call.text.includes("UPDATE tasks")));
  }
});

test("timeline deadline changes return only the saved deadline and IDs without loading task details", async () => {
  for (const scheduled_at of ["2026-12-27T10:23:55.456Z", "2026-12-27T10:23:55Z", "", null]) {
    const client = transitionClient({
      locked: { id: 10, status: "pending", project_id: 1 },
      updated: { project_id: 1, scheduled_at: scheduled_at ? new Date(scheduled_at) : null, source_memo_text: "memo", description: "detail" },
    });
    const result = await updateTask(client, "7", "10", { expected_project_id: "1", scheduled_at });
    assert.deepEqual(result, { task: { id: "10", project_id: "1", scheduled_at: scheduled_at ? new Date(scheduled_at).toISOString() : null } });
    assert.equal(client.calls.length, 4);
    assert.match(client.calls[1].text, /FOR UPDATE/);
    assert.match(client.calls[2].text, /UPDATE tasks SET scheduled_at[\s\S]*RETURNING id, project_id, scheduled_at AT TIME ZONE 'UTC'/);
    assert.deepEqual(client.calls[2].values, ["10", scheduled_at || null]);
    assert.equal(client.calls[3].text, "COMMIT");
  }
});

test("timeline deadline updates reject missing or invalid deadlines and additional task fields", async () => {
  for (const fields of [
    {}, { scheduled_at: "", project_id: "2" }, { scheduled_at: "", title: "change" },
    { scheduled_at: [] }, { scheduled_at: "2026-02-30T10:23:55Z" }, { scheduled_at: "2026-12-27T10:23:55" },
  ]) {
    const client = transitionClient({ locked: { id: 10, status: "pending", project_id: 1 } });
    await assert.rejects(updateTask(client, "7", "10", { expected_project_id: "1", ...fields }), TaskRequestError);
    assert.ok(!client.calls.some(call => call.text.includes("UPDATE tasks")));
    assert.equal(client.calls.at(-1).text, "ROLLBACK");
  }
});

test("ordinary deadline edits still return the task detail", async () => {
  const client = transitionClient();
  const result = await updateTask(client, "7", "10", { scheduled_at: "" });
  assert.equal(result.task.title, "LP文言");
  assert.deepEqual(result.task.related_documents, []);
});

test("task update changes only supplied editable fields and keeps the write atomic", async () => {
  const client = transitionClient({ locked: { id: 10, status: "pending", project_id: 1, project_status_option_id: 20 } });
  await updateTask(client, "7", "10", { title: " 更新後 ", labels: ["重要", "重要", ""] });
  const update = client.calls.find((call) => call.text.includes("UPDATE tasks"));
  assert.match(update.text, /title =/);
  assert.match(update.text, /labels =/);
  assert.doesNotMatch(update.text, /revision_count =/);
  assert.equal(update.values.includes("更新後"), true);
  assert.equal(update.values.includes(JSON.stringify(["重要"])), true);
  assert.equal(client.calls.at(-1).text, "COMMIT");
});

test("task creation inserts a pending task, creation event, and usage count atomically", async () => {
  const calls = [];
  const client = { calls, async query(text, values) {
    calls.push({ text, values });
    if (text.includes("FROM users") && text.includes("FOR UPDATE")) return { rows: [{ plan: "free", task_usage_count: 2, period_current: true }] };
    if (text.includes("SELECT p.id::text FROM projects")) return { rows: [{ id: "3" }] };
    if (text.includes("max(board_position)")) return { rows: [{ next_position: 4 }] };
    if (text.includes("FROM project_status_options")) return { rows: [{ id: "21" }] };
    if (text.includes("INSERT INTO tasks")) return { rows: [{ id: "10" }] };
    if (text.includes("FROM tasks t")) return { rows: [taskRow({ id: 10, title: "競合調査", project_id: 3 })] };
    return { rows: [] };
  } };
  const result = await createTask(client, "7", {
    title: " 競合調査 ", project_id: "3", labels: ["競合", "", "競合"], external_url: " https://example.com/report ",
  });
  assert.equal(result.task.title, "競合調査");
  const insert = calls.find((call) => call.text.includes("INSERT INTO tasks"));
  assert.equal(insert.values[1], "競合調査");
  assert.equal(insert.values[9], JSON.stringify(["競合"]));
  assert.equal(insert.values[12], "https://example.com/report");
  assert.equal(calls.some((call) => call.text.includes("event_type") && call.text.includes("'created'")), true);
  assert.equal(calls.some((call) => call.text.includes("task_usage_count = task_usage_count + 1")), true);
  assert.equal(calls.at(-2).text, "COMMIT");
  assert.match(calls.at(-1).text.text, /INSERT INTO product_events/);
  assert.equal(calls.at(-1).text.values[2], "next_action_set");
});

test("task creation succeeds for a free user even at the former monthly limit", async () => {
  const calls = [];
  const client = { calls, async query(text) {
    calls.push({ text });
    if (text.includes("FROM users") && text.includes("FOR UPDATE")) return { rows: [{ task_usage_count: 5, period_current: true }] };
    if (text.includes("INSERT INTO tasks")) return { rows: [{ id: "11" }] };
    if (text.includes("FROM tasks t")) return { rows: [taskRow({ id: 11, title: "6件目" })] };
    return { rows: [] };
  } };
  const result = await createTask(client, "7", { title: "6件目" });
  assert.equal(result.task.title, "6件目");
  assert.equal(calls.some((call) => call.text.includes("INSERT INTO tasks")), true);
  assert.equal(calls.some((call) => call.text.includes("task_usage_count = task_usage_count + 1")), true);
  assert.equal(calls.at(-2).text, "COMMIT");
  assert.match(calls.at(-1).text.text, /INSERT INTO product_events/);
});

test("task creation rejects a non-http external URL before INSERT", async () => {
  const calls = [];
  const client = { calls, async query(text) {
    calls.push({ text });
    if (text.includes("FROM users") && text.includes("FOR UPDATE")) return { rows: [{ plan: "pro", task_usage_count: 0, period_current: true }] };
    return { rows: [] };
  } };
  await assert.rejects(
    createTask(client, "7", { title: "危険なURL", external_url: "javascript:alert(1)" }),
    (error) => error instanceof TaskValidationError && error.details.external_url[0] === "はhttp(s)の公開URLを指定してください",
  );
  assert.equal(calls.some((call) => call.text.includes("INSERT INTO tasks")), false);
  assert.equal(calls.at(-1).text, "ROLLBACK");
});

test("task creation stores a blank external URL as null", async () => {
  const calls = [];
  const client = { calls, async query(text, values) {
    calls.push({ text, values });
    if (text.includes("FROM users") && text.includes("FOR UPDATE")) return { rows: [{ plan: "pro", task_usage_count: 0, period_current: true }] };
    if (text.includes("INSERT INTO tasks")) return { rows: [{ id: "12" }] };
    if (text.includes("FROM tasks t")) return { rows: [taskRow({ id: 12, title: "URLなし" })] };
    return { rows: [] };
  } };
  await createTask(client, "7", { title: "URLなし", external_url: "   " });
  const insert = calls.find((call) => call.text.includes("INSERT INTO tasks"));
  assert.equal(insert.values[12], null);
  assert.equal(calls.at(-2).text, "COMMIT");
  assert.equal(calls.at(-1).text.values[2], "next_action_set");
});

function taskRow(overrides = {}) {
  return {
    id: 10, user_id: 7, title: "LP文言", status: "in_progress", delegation_type: "other",
    revision_count: 0, board_position: 0, time_budget_minutes: 30,
    created_at: new Date("2026-09-10T00:00:00Z"), scheduled_at: null, approved_at: null,
    project_id: null, project_name: null, labels: [], external_url: null,
    source_memo_id: null, source_memo_text: "",
    description: "", objective: "", expected_output: "", ai_plan: [], checklist: [],
    output_markdown: "", sections: [], option_id: null, project_status_option_id: null,
    ...overrides,
  };
}

function transitionClient({ locked, option, updated } = {}) {
  const calls = [];
  return {
    calls,
    async query(text, values) {
      calls.push({ text, values });
      if (text.includes("FOR UPDATE")) {
        return { rows: [locked ?? { id: 10, status: "pending", project_id: null, project_status_option_id: null }] };
      }
      if (text.includes("FROM project_status_options")) return { rows: option ? [option] : [] };
      if (text.includes("UPDATE tasks")) return { rows: [taskRow(updated)] };
      if (text.includes("FROM tasks t")) return { rows: [taskRow()] };
      return { rows: [] };
    },
  };
}

test("task transition updates status and records the Rails status event atomically", async () => {
  const client = transitionClient();
  const result = await transitionTask(client, "7", "10", { status: "in_progress" });

  assert.equal(result.task.status, "in_progress");
  assert.match(client.calls[1].text, /t\.user_id = \$1::bigint/);
  assert.match(client.calls[1].text, /project_memberships/);
  assert.deepEqual(client.calls[1].values, ["7", "10"]);
  assert.deepEqual(client.calls.slice(0, 4).map((call) => call.text.trim().split(/\s+/).slice(0, 2).join(" ")), [
    "BEGIN", "SELECT t.id,", "UPDATE tasks", "INSERT INTO",
  ]);
  assert.equal(client.calls.at(-1).text, "COMMIT");
  assert.deepEqual(client.calls[2].values, ["10", "in_progress", null]);
  assert.match(client.calls[2].text, /approved_at = CASE WHEN \$2 = 'approved'/);
  assert.deepEqual(client.calls[3].values, ["10", "pending", "in_progress"]);
});

test("task transition sets or clears the deadline in the status UPDATE", async () => {
  for (const scheduledAt of ["2026-11-25T11:00:00.000Z", null]) {
    const client = transitionClient();
    await transitionTask(client, "7", "10", { status: "in_progress", scheduledAt });
    const updates = client.calls.filter(({ text }) => text.includes("UPDATE tasks"));
    assert.equal(updates.length, 1);
    assert.match(updates[0].text, /scheduled_at = \$4/);
    assert.deepEqual(updates[0].values, ["10", "in_progress", null, scheduledAt]);
    assert.equal(client.calls.at(-1).text, "COMMIT");
  }
});

test("task transition rolls back before writing an invalid status", async () => {
  const client = transitionClient();
  await assert.rejects(
    transitionTask(client, "7", "10", { status: "archived" }),
    TaskStatusInvalidError,
  );
  assert.equal(client.calls[0].text, "BEGIN");
  assert.match(client.calls[1].text, /FOR UPDATE/);
  assert.equal(client.calls[2].text, "ROLLBACK");
});

test("task transition validates a project status option and uses its canonical status", async () => {
  const client = transitionClient({
    locked: { id: 10, status: "waiting_approval", project_id: 1, project_status_option_id: null },
    option: { id: "23", canonical_status: "approved" },
  });

  await transitionTask(client, "7", "10", { status: "ignored", statusOptionId: "23" });
  const update = client.calls.find((call) => call.text.includes("UPDATE tasks"));
  const event = client.calls.find((call) => call.text.includes("INSERT INTO task_status_events"));
  assert.deepEqual(update.values, ["10", "approved", "23"]);
  assert.deepEqual(event.values, ["10", "waiting_approval", "approved"]);
});

test("task transition rejects a malformed status option before UPDATE", async () => {
  const client = transitionClient({
    locked: { id: 10, status: "pending", project_id: 1, project_status_option_id: null },
  });
  await assert.rejects(
    transitionTask(client, "7", "10", { status: "pending", statusOptionId: "not-an-id" }),
    TaskStatusOptionInvalidError,
  );
  assert.equal(client.calls.some((call) => call.text.includes("UPDATE tasks")), false);
  assert.equal(client.calls.at(-1).text, "ROLLBACK");
});

test("status-only transition re-syncs the project option instead of clearing it", async () => {
  // 回帰: 詳細/ボードから status だけで遷移すると project_status_option_id が NULL になり、
  // 再表示時に詳細のセレクトが先頭の「Ready」に見えていた。
  const client = transitionClient({
    locked: { id: 36, status: "pending", project_id: 1, project_status_option_id: 236 },
    option: { id: "237" },
  });
  await transitionTask(client, "7", "36", { status: "in_progress" });
  const optionLookup = client.calls.find((call) => call.text.includes("FROM project_status_options"));
  assert.match(optionLookup.text, /canonical_status = \$2/);
  assert.match(optionLookup.text, /ORDER BY \(id = \$3::bigint\) DESC, position, id/);
  assert.deepEqual(optionLookup.values, [1, "in_progress", 236]);
  const update = client.calls.find((call) => call.text.includes("UPDATE tasks"));
  assert.deepEqual(update.values, ["36", "in_progress", "237"]);
  assert.equal(client.calls.at(-1).text, "COMMIT");
});

test("status-only transition without a matching project option stores null", async () => {
  const client = transitionClient({
    locked: { id: 36, status: "pending", project_id: 1, project_status_option_id: 236 },
  });
  await transitionTask(client, "7", "36", { status: "in_progress" });
  const update = client.calls.find((call) => call.text.includes("UPDATE tasks"));
  assert.deepEqual(update.values, ["36", "in_progress", null]);
});

test("task approval only accepts waiting approval and records the status event", async () => {
  const client = transitionClient({
    locked: { id: 10, status: "waiting_approval", project_id: 1, project_status_option_id: 22 },
    option: { id: "23" },
  });
  await approveTask(client, "7", "10");
  const update = client.calls.find((call) => call.text.includes("UPDATE tasks"));
  const event = client.calls.find((call) => call.text.includes("INSERT INTO task_status_events"));
  assert.deepEqual(update.values, ["10", "approved", "23"]);
  const optionLookup = client.calls.find((call) => call.text.includes("FROM project_status_options"));
  assert.deepEqual(optionLookup.values, [1, "approved", 22]);
  assert.deepEqual(event.values, ["10", "waiting_approval", "approved"]);
  assert.equal(client.calls.at(-2).text, "COMMIT");
  assert.match(client.calls.at(-1).text.text, /INSERT INTO product_events/);
  assert.equal(client.calls.at(-1).text.values[2], "task_completed");
});

test("task approval rolls back when the task is not waiting approval", async () => {
  const client = transitionClient();
  await assert.rejects(approveTask(client, "7", "10"), TaskNotWaitingApprovalError);
  assert.equal(client.calls.some((call) => call.text.includes("UPDATE tasks")), false);
  assert.equal(client.calls.at(-1).text, "ROLLBACK");
});

test("partial approval normalizes sections and increments the revision atomically", async () => {
  const client = transitionClient({
    locked: { id: 10, status: "waiting_approval", project_id: 1, project_status_option_id: 22 },
    option: { id: "24" },
  });
  await partialApproveTask(client, "7", "10", [
    { heading: " 結論 ", status: "ok", revision_note: "ignored" },
    { heading: " 詳細 ", status: "revising", revision_note: " 根拠を追加 " },
  ]);

  const update = client.calls.find((call) => call.text.includes("UPDATE tasks"));
  const event = client.calls.find((call) => call.text.includes("INSERT INTO task_status_events"));
  assert.deepEqual(update.values, ["10", "revising", "24", JSON.stringify([
    { heading: "結論", status: "ok", revision_note: null },
    { heading: "詳細", status: "revising", revision_note: "根拠を追加" },
  ])]);
  assert.match(update.text, /approved_at = NULL/);
  assert.match(update.text, /revision_count = revision_count \+ 1/);
  assert.deepEqual(event.values, ["10", "waiting_approval", "revising"]);
  assert.equal(client.calls.at(-1).text, "COMMIT");
});

test("partial approval rejects invalid section input before UPDATE", async () => {
  const client = transitionClient({
    locked: { id: 10, status: "waiting_approval", project_id: 1, project_status_option_id: null },
  });
  await assert.rejects(
    partialApproveTask(client, "7", "10", [{ heading: "詳細", status: "revising", revision_note: " " }]),
    TaskRequestError,
  );
  assert.equal(client.calls.some((call) => call.text.includes("UPDATE tasks")), false);
  assert.equal(client.calls.at(-1).text, "ROLLBACK");
});

test("partial approval requires at least one revising section", async () => {
  const client = transitionClient({
    locked: { id: 10, status: "waiting_approval", project_id: 1, project_status_option_id: null },
  });
  await assert.rejects(
    partialApproveTask(client, "7", "10", [{ heading: "結論", status: "ok", revision_note: null }]),
    TaskSectionRevisionRequiredError,
  );
  assert.equal(client.calls.some((call) => call.text.includes("UPDATE tasks")), false);
  assert.equal(client.calls.at(-1).text, "ROLLBACK");
});

test("partial approval rolls back before validating sections when the task is not waiting approval", async () => {
  const client = transitionClient();
  await assert.rejects(
    partialApproveTask(client, "7", "10", undefined),
    TaskNotWaitingApprovalError,
  );
  assert.equal(client.calls.some((call) => call.text.includes("UPDATE tasks")), false);
  assert.equal(client.calls.at(-1).text, "ROLLBACK");
});

test("task revision stores one normalized whole-task section and increments the revision", async () => {
  const client = transitionClient({
    locked: { id: 10, status: "waiting_approval", project_id: 1, project_status_option_id: 22 },
    option: { id: "24" },
  });
  await reviseTask(client, "7", "10", " 全体の根拠を見直す ");

  const update = client.calls.find((call) => call.text.includes("UPDATE tasks"));
  const event = client.calls.find((call) => call.text.includes("INSERT INTO task_status_events"));
  assert.deepEqual(update.values, ["10", "revising", "24", JSON.stringify([
    { heading: "(全体)", status: "revising", revision_note: "全体の根拠を見直す" },
  ])]);
  assert.match(update.text, /revision_count = revision_count \+ 1/);
  assert.deepEqual(event.values, ["10", "waiting_approval", "revising"]);
  assert.equal(client.calls.at(-1).text, "COMMIT");
});

test("task revision rejects a blank note without updating the task", async () => {
  const client = transitionClient({
    locked: { id: 10, status: "waiting_approval", project_id: 1, project_status_option_id: null },
  });
  await assert.rejects(reviseTask(client, "7", "10", "  "), TaskRevisionNoteRequiredError);
  assert.equal(client.calls.some((call) => call.text.includes("UPDATE tasks")), false);
  assert.equal(client.calls.at(-1).text, "ROLLBACK");
});
