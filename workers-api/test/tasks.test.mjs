import assert from "node:assert/strict";
import test from "node:test";
import { sanitizeSqlLike } from "../src/documents.ts";
import { AccessibleProjectNotFoundError, PostgresProjectReader, TaskNotFoundError } from "../src/projects.ts";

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

function taskRow(overrides = {}) {
  return {
    id: 10,
    title: "LP文言",
    status: "waiting_approval",
    delegation_type: "other",
    revision_count: 0,
    board_position: 0,
    time_budget_minutes: 30,
    created_at: new Date("2026-09-10T00:00:00Z"),
    scheduled_at: null,
    approved_at: null,
    project_id: 1,
    project_name: "ReNote β",
    labels: ["lp"],
    external_url: null,
    source_memo_id: null,
    source_memo_text: "",
    description: "detail",
    objective: "ship",
    expected_output: "copy",
    ai_plan: [],
    checklist: ["check"],
    output_markdown: "成果物",
    sections: [],
    option_id: null,
    ...overrides,
  };
}

test("task show is visible to the owner or project member and includes detail fields", async () => {
  const calls = [];
  const client = {
    calls,
    async query(text, values) {
      calls.push({ text, values });
      if (text.includes("FROM tasks t")) return { rows: [taskRow()] };
      if (text.includes("FROM documents") && text.includes("source_task_id")) {
        return {
          rows: [{
            id: 20, title: "保存済みページ", document_type: "draft",
            generated_at: new Date("2026-09-10T04:00:00Z"),
          }],
        };
      }
      return { rows: [] };
    },
  };
  const payload = await new PostgresProjectReader(client, "7").getTask("10");

  assert.deepEqual(calls[0].values, ["7", "10"]);
  assert.match(calls[0].text, /t\.user_id = \$1/);
  assert.match(calls[0].text, /project_memberships/);
  assert.equal(payload.task.id, "10");
  assert.equal(payload.task.description, "detail");
  assert.equal(payload.task.output_markdown, "成果物");
  assert.equal(payload.task.related_documents[0].id, "20");
  assert.match(calls[1].text, /user_id = \$2::bigint/);
  assert.match(calls[1].text, /d\.project_id IS NOT DISTINCT FROM t\.project_id/);
  assert.match(calls[1].text, /t\.project_id IS NOT DISTINCT FROM \$3::bigint/);
  assert.match(calls[1].text, /CURRENT_TIMESTAMP/);
  assert.deepEqual(calls[1].values, ["10", "7", 1]);
  assert.equal("memories" in payload.task, false);
  assert.equal("status_events" in payload.task, false);
});

test("task show 404s for a task that is not visible", async () => {
  const client = clientWith([[]]);
  await assert.rejects(
    () => new PostgresProjectReader(client, "7").getTask("99"),
    (error) => {
      assert.ok(error instanceof TaskNotFoundError);
      assert.equal(error.message, "Couldn't find Task with 'id'=99");
      return true;
    },
  );
  assert.equal(client.calls.length, 1);
});

test("task show rejects a non-numeric id before querying", async () => {
  const client = clientWith([]);
  await assert.rejects(
    () => new PostgresProjectReader(client, "7").getTask("not-a-number"),
    (error) => error instanceof TaskNotFoundError,
  );
  assert.equal(client.calls.length, 0);
});

const NOW = new Date("2026-09-11T05:00:00.000Z");
const TOKYO_DAY_START = new Date("2026-09-10T15:00:00.000Z");
const TOKYO_DAY_END = new Date("2026-09-11T15:00:00.000Z");
const TOKYO_WEEK_START = new Date("2026-09-06T15:00:00.000Z");
const TOKYO_WEEK_END = new Date("2026-09-13T15:00:00.000Z");

test("task index uses owner-or-member visibility and omits detail fields", async () => {
  const client = clientWith([[taskRow()]]);
  const payload = await new PostgresProjectReader(client, "7").listTasks({
    status: "waiting_approval",
    incomplete: true,
    delegationType: "research",
    q: "100% 要件",
    limit: 20,
    now: NOW,
  });

  assert.equal(client.calls.length, 1);
  assert.match(client.calls[0].text, /t\.user_id = \$1/);
  assert.match(client.calls[0].text, /project_memberships/);
  assert.match(client.calls[0].text, /t\.status = \$2/);
  assert.match(client.calls[0].text, /t\.status = ANY\(\$3::text\[\]\)/);
  assert.match(client.calls[0].text, /t\.delegation_type = \$4/);
  assert.match(client.calls[0].text, /t\.title ILIKE \$5/);
  assert.match(client.calls[0].text, /ORDER BY t\.created_at DESC LIMIT \$6/);
  assert.deepEqual(client.calls[0].values, [
    "7",
    "waiting_approval",
    ["pending", "in_progress", "waiting_approval", "revising", "failed"],
    "research",
    `%${sanitizeSqlLike("100% 要件")}%`,
    20,
  ]);
  assert.equal(payload.tasks[0].id, "10");
  assert.equal("description" in payload.tasks[0], false);
  assert.equal("related_documents" in payload.tasks[0], false);
  assert.equal("ai_run" in payload.tasks[0], false);
});

test("task index home preview binds Tokyo day bounds and chosen ids", async () => {
  const client = clientWith([[taskRow({ id: 42 })]]);
  await new PostgresProjectReader(client, "7").listTasks({
    incomplete: true,
    preview: "home",
    previewPeriod: "today",
    previewSources: ["scheduled_today", "chosen_today"],
    selectedTaskIds: ["42", "42", "abc", ""],
    limit: 1,
    now: NOW,
  });

  const { text, values } = client.calls[0];
  const where = text.split("ORDER BY")[0];
  assert.match(where, /t\.scheduled_at >= \$3 AND t\.scheduled_at < \$4/);
  assert.match(where, /t\.id = ANY\(\$5::bigint\[\]\)/);
  assert.doesNotMatch(where, /t\.status = 'in_progress'/);
  assert.match(text, /CASE WHEN t\.id = ANY\(\$6::bigint\[\]\) THEN 0 ELSE 1 END ASC/);
  assert.deepEqual(values.slice(0, 7), [
    "7",
    ["pending", "in_progress", "waiting_approval", "revising", "failed"],
    TOKYO_DAY_START,
    TOKYO_DAY_END,
    ["42"],
    ["42"],
    TOKYO_DAY_START,
  ]);
  assert.deepEqual(values.at(-1), 1);
});

test("task index home week preview uses Tokyo Monday bounds", async () => {
  const client = clientWith([[]]);
  await new PostgresProjectReader(client, "7").listTasks({
    preview: "home",
    previewPeriod: "week",
    now: NOW,
  });

  const { text, values } = client.calls[0];
  assert.match(text, /t\.scheduled_at >= \$2 AND t\.scheduled_at < \$3/);
  assert.match(text, /ORDER BY t\.scheduled_at ASC, t\.created_at DESC$/);
  assert.deepEqual(values, ["7", TOKYO_WEEK_START, TOKYO_WEEK_END]);
});

test("task index project_list uses DISTINCT ON project_id", async () => {
  const client = clientWith([[taskRow()]]);
  await new PostgresProjectReader(client, "7").listTasks({
    incomplete: true,
    preview: "project_list",
    now: NOW,
  });

  const { text } = client.calls[0];
  assert.match(text, /SELECT DISTINCT ON \(t\.project_id\) t\.\*/);
  assert.match(text, /t\.project_id IS NOT NULL/);
  assert.match(text, /ORDER BY t\.project_id ASC/);
});

test("task index 404s an inaccessible project_id with the Rails Japanese message", async () => {
  const client = clientWith([[]]);
  await assert.rejects(
    () => new PostgresProjectReader(client, "7").listTasks({ projectId: "99" }),
    (error) => {
      assert.ok(error instanceof AccessibleProjectNotFoundError);
      assert.equal(error.message, "プロジェクトが見つかりません。削除済みか、アクセス権がありません。");
      return true;
    },
  );
  assert.equal(client.calls.length, 1);
  assert.match(client.calls[0].text, /FROM projects vis/);
  assert.deepEqual(client.calls[0].values, ["99", "7"]);
});

test("task index rejects a non-numeric project_id before querying", async () => {
  const client = clientWith([]);
  await assert.rejects(
    () => new PostgresProjectReader(client, "7").listTasks({ projectId: "not-a-number" }),
    (error) => error instanceof AccessibleProjectNotFoundError,
  );
  assert.equal(client.calls.length, 0);
});

test("task index treats blank filters as absent like Rails present?", async () => {
  const client = clientWith([[taskRow()]]);
  await new PostgresProjectReader(client, "7").listTasks({
    status: "   ",
    projectId: " \t ",
    delegationType: "  ",
    q: "  ",
    now: NOW,
  });

  assert.equal(client.calls.length, 1);
  assert.doesNotMatch(client.calls[0].text, /t\.status = \$/);
  assert.doesNotMatch(client.calls[0].text, /t\.project_id =/);
  assert.doesNotMatch(client.calls[0].text, /t\.delegation_type =/);
  assert.doesNotMatch(client.calls[0].text, /ILIKE/);
  assert.deepEqual(client.calls[0].values, ["7"]);
});

test("task linked document creation rejects an invalid type atomically", async () => {
  const client = clientWith([[], [taskRow({ project_id: 1, delegation_type: "other" })]]);
  await assert.rejects(
    () => new PostgresProjectReader(client, "7").createTaskDocument("10", { title: "成果", document_type: "video" }),
    /document_typeが不正です/,
  );
  assert.equal(client.calls[0].text, "BEGIN");
  assert.match(client.calls[1].text, /user_id = \$1/);
  assert.equal(client.calls.at(-1).text, "ROLLBACK");
  assert.equal(client.calls.some(({ text }) => text.includes("INSERT INTO documents")), false);
});

for (const projectId of ["1", null]) test(`task in project ${projectId} rejects linking a document from another project`, async () => {
  const client = clientWith([[], [taskRow({ project_id: projectId })], [{ id: "20", project_id: "2", source_task_id: null }]]);
  await assert.rejects(
    () => new PostgresProjectReader(client, "7").linkTaskDocument("10", "20"),
    /同じプロジェクトのドキュメントだけ紐づけできます/,
  );
  assert.equal(client.calls.at(-1).text, "ROLLBACK");
  assert.equal(client.calls.some(({ text }) => text.startsWith("UPDATE documents")), false);
});
