import assert from "node:assert/strict";
import test from "node:test";
import { parseVisitedParam, queryHomeResume } from "../src/home-resume.ts";

const NOW = new Date("2026-10-05T12:00:00.000Z");
const JST_TODAY_START = "2026-10-04T15:00:00.000Z"; // 2026-10-05T00:00:00+09:00

function clientFor(handlers = []) {
  const calls = [];
  return {
    calls,
    async query(text, values) {
      const sql = typeof text === "string" ? text : text.text;
      calls.push({ sql, values });
      for (const [pattern, rows] of handlers) {
        if (pattern.test(sql)) return { rows: typeof rows === "function" ? rows(values) : rows };
      }
      return { rows: [] };
    },
  };
}

const PROJECTS = /SELECT p\.id, p\.name, p\.last_activity_at/;
const VISITED_DOC = /FROM documents d WHERE d\.id = ANY/;
const VISITED_TASK = /FROM tasks t WHERE t\.id = ANY/;
const VISITED_MEMO = /FROM memos m WHERE m\.id = ANY/;
const OVERDUE = /scheduled_at < \$2::timestamptz/;
const IN_PROGRESS = /t\.status = 'in_progress'/;
const REMAINING = /COUNT\(\*\)::int AS count[\s\S]*FROM tasks t/;
const SUGGESTED = /m\.status = 'suggested'/;
const TASK_EVENTS = /task_status_events/;
const DOC_ACTIVITY = /MAX\(d\.updated_at\)/;
const MEMO_ACTIVITY = /MAX\(m\.created_at\) AS latest_at/;

function baseHandlers(rows = {}) {
  return [
    [PROJECTS, rows.projects ?? []],
    [VISITED_DOC, rows.visitedDocs ?? []],
    [VISITED_TASK, rows.visitedTasks ?? []],
    [VISITED_MEMO, rows.visitedMemos ?? []],
    [OVERDUE, rows.overdue ?? []],
    [IN_PROGRESS, rows.inProgress ?? []],
    [REMAINING, rows.remaining ?? []],
    [SUGGESTED, rows.suggested ?? []],
    [TASK_EVENTS, rows.taskEvents ?? []],
    [DOC_ACTIVITY, rows.docActivity ?? []],
    [MEMO_ACTIVITY, rows.memoActivity ?? []],
  ];
}

test("parseVisitedParam keeps well-formed refs, dedupes by project, and caps at 20", () => {
  const values = ["5:document:78", "bad", "5:task:9", "7:memo:1", "x:document:1", "3:ghost:2"];
  const parsed = parseVisitedParam(values);
  assert.deepEqual(parsed.visited, [
    { projectId: "5", kind: "document", entityId: "78" },
    { projectId: "7", kind: "memo", entityId: "1" },
  ]);
  assert.deepEqual(parsed.invalid, []);
  const many = Array.from({ length: 30 }, (_, i) => `${i + 1}:task:${i + 1}`);
  assert.equal(parseVisitedParam(many).visited.length, 20);
});

test("parseVisitedParam echoes out-of-range ids as invalid without consuming dedup slots", () => {
  const parsed = parseVisitedParam([
    "5:task:9223372036854775808",
    "5:task:9",
    "007:document:1",
    "6:memo:0",
    "9223372036854775807:memo:2",
  ]);
  assert.deepEqual(parsed.visited, [
    { projectId: "5", kind: "task", entityId: "9" },
    { projectId: "9223372036854775807", kind: "memo", entityId: "2" },
  ]);
  assert.deepEqual(parsed.invalid, [
    { project_id: "5", kind: "task", entity_id: "9223372036854775808" },
    { project_id: "007", kind: "document", entity_id: "1" },
    { project_id: "6", kind: "memo", entity_id: "0" },
  ]);
});

test("resolves priority order: scheduled_task > in_progress_task > last_opened", async () => {
  const client = clientFor(baseHandlers({
    projects: [
      { id: 1, name: "P1", last_activity_at: "2026-10-05T00:00:00Z" },
      { id: 2, name: "P2", last_activity_at: "2026-10-05T01:00:00Z" },
      { id: 3, name: "P3", last_activity_at: "2026-10-05T02:00:00Z" },
    ],
    overdue: [{ project_id: 1, id: 11, title: "overdue", scheduled_at: "2026-10-04T00:00:00Z", updated_at: "2026-10-04T01:00:00Z" }],
    inProgress: [
      { project_id: 1, id: 11, title: "overdue", updated_at: "2026-10-04T01:00:00Z" },
      { project_id: 2, id: 21, title: "wip", updated_at: "2026-10-04T01:00:00Z" },
    ],
    remaining: [{ project_id: 1, count: 3 }, { project_id: 2, count: 2 }, { project_id: 3, count: 5 }],
    suggested: [{ project_id: 1, count: 2, oldest_id: 31, latest_at: "2026-10-04T00:00:00Z" }],
    visitedDocs: [
      { id: 50, project_id: 2, title: "doc2", updated_at: "2026-10-04T06:00:00Z" },
      { id: 51, project_id: 3, title: "doc3", updated_at: "2026-10-04T06:00:00Z" },
    ],
  }));
  const result = await queryHomeResume(client, "7", {
    now: NOW,
    visited: [
      { projectId: "2", kind: "document", entityId: "50" },
      { projectId: "3", kind: "document", entityId: "51" },
    ],
  });
  const byId = new Map(result.items.map((item) => [item.project_id, item.resume]));
  assert.equal(byId.get("1").kind, "scheduled_task");
  assert.equal(byId.get("1").task_id, "11");
  assert.equal(byId.get("2").kind, "in_progress_task");
  assert.equal(byId.get("3").kind, "last_opened");
  assert.equal(byId.get("3").document_id, "51");
  assert.equal(byId.get("3").title, "doc3");
  assert.deepEqual(result.invalid_visited, []);
});

test("resolves lower priorities: suggested_memos > remaining, and empty projects drop out", async () => {
  const client = clientFor(baseHandlers({
    projects: [
      { id: 4, name: "P4", last_activity_at: "2026-10-05T03:00:00Z" },
      { id: 5, name: "P5", last_activity_at: "2026-10-05T04:00:00Z" },
      { id: 6, name: "P6", last_activity_at: "2026-10-05T05:00:00Z" },
    ],
    remaining: [{ project_id: 4, count: 0 }, { project_id: 5, count: 7 }, { project_id: 6, count: 0 }],
    suggested: [{ project_id: 4, count: 2, oldest_id: 41, latest_at: "2026-10-04T00:00:00Z" }],
  }));
  const result = await queryHomeResume(client, "7", { now: NOW });
  const byId = new Map(result.items.map((item) => [item.project_id, item.resume]));
  assert.equal(byId.get("4").kind, "suggested_memos");
  assert.equal(byId.get("4").memo_id, "41");
  assert.equal(byId.get("4").count, 2);
  assert.equal(byId.get("5").kind, "remaining");
  assert.equal(byId.get("5").count, 7);
  assert.equal(byId.get("6"), undefined);
});

test("JST day boundary: scheduled_at earlier than JST today 00:00 only", async () => {
  const client = clientFor(baseHandlers({
    projects: [{ id: 1, name: "P1", last_activity_at: null }],
    remaining: [{ project_id: 1, count: 1 }],
  }));
  await queryHomeResume(client, "7", { now: NOW });
  const overdueCall = client.calls.find(({ sql }) => OVERDUE.test(sql));
  assert.equal(overdueCall.values[1], JST_TODAY_START);
});

test("visited refs failing validation are echoed in invalid_visited", async () => {
  const client = clientFor(baseHandlers({
    projects: [{ id: 5, name: "P5", last_activity_at: null }],
    visitedDocs: [{ id: 78, project_id: 9, title: "moved doc", updated_at: "2026-10-05T00:00:00Z" }],
    visitedTasks: [],
    remaining: [{ project_id: 5, count: 2 }],
  }));
  const result = await queryHomeResume(client, "7", {
    now: NOW,
    visited: [
      { projectId: "5", kind: "document", entityId: "78" }, // moved to another project
      { projectId: "5", kind: "task", entityId: "40" },     // deleted or invisible
      { projectId: "9", kind: "memo", entityId: "3" },      // project not a candidate
    ],
  });
  assert.deepEqual(result.invalid_visited, [
    { project_id: "5", kind: "document", entity_id: "78" },
    { project_id: "5", kind: "task", entity_id: "40" },
    { project_id: "9", kind: "memo", entity_id: "3" },
  ]);
  assert.equal(result.items[0].resume.kind, "remaining");
});

test("valid visited refs are never reported invalid even when the project misses the top 3", async () => {
  const client = clientFor(baseHandlers({
    projects: [
      { id: 1, name: "P1", last_activity_at: "2026-10-05T03:00:00Z" },
      { id: 2, name: "P2", last_activity_at: "2026-10-05T02:00:00Z" },
      { id: 3, name: "P3", last_activity_at: "2026-10-05T01:00:00Z" },
      { id: 4, name: "P4", last_activity_at: "2026-10-04T00:00:00Z" },
    ],
    remaining: [
      { project_id: 1, count: 1 }, { project_id: 2, count: 1 },
      { project_id: 3, count: 1 }, { project_id: 4, count: 0 },
    ],
    visitedDocs: [{ id: 8, project_id: 4, title: "keep me", updated_at: "2026-10-04T00:00:00Z" }],
  }));
  const result = await queryHomeResume(client, "7", {
    now: NOW,
    visited: [{ projectId: "4", kind: "document", entityId: "8" }],
  });
  assert.equal(result.items.length, 3);
  assert.deepEqual(result.items.map((item) => item.project_id), ["1", "2", "3"]);
  assert.deepEqual(result.invalid_visited, []);
});

test("memo visibility for visited validation covers owner, shares, and channel membership", async () => {
  const client = clientFor(baseHandlers({
    projects: [{ id: 5, name: "P5", last_activity_at: null }],
    visitedMemos: [{ id: 9, project_id: 5, title: "shared memo", updated_at: "2026-10-05T00:00:00Z" }],
  }));
  const result = await queryHomeResume(client, "7", {
    now: NOW,
    visited: [{ projectId: "5", kind: "memo", entityId: "9" }],
  });
  assert.equal(result.items[0].resume.kind, "last_opened");
  assert.equal(result.items[0].resume.memo_id, "9");
  const memoCall = client.calls.find(({ sql }) => VISITED_MEMO.test(sql));
  assert.match(memoCall.sql, /memo_shares/);
  assert.match(memoCall.sql, /memo_channels/);
  assert.match(memoCall.sql, /channel_memberships/);
});

test("suggested memos aggregate is owner-scoped and returns the oldest memo", async () => {
  const client = clientFor(baseHandlers({
    projects: [{ id: 5, name: "P5", last_activity_at: null }],
    suggested: [{ project_id: 5, count: 3, oldest_id: 41, latest_at: "2026-10-04T00:00:00Z" }],
  }));
  const result = await queryHomeResume(client, "7", { now: NOW });
  assert.equal(result.items[0].resume.kind, "suggested_memos");
  const suggestedCall = client.calls.find(({ sql }) => SUGGESTED.test(sql));
  assert.match(suggestedCall.sql, /m\.user_id = \$2::bigint/);
  assert.match(suggestedCall.sql, /ORDER BY m\.created_at ASC, m\.id ASC/);
  assert.equal(suggestedCall.values[1], "7");
});

test("empty signals produce empty items without emitting invalid refs", async () => {
  const client = clientFor(baseHandlers({
    projects: [{ id: 1, name: "P1", last_activity_at: null }],
  }));
  const result = await queryHomeResume(client, "7", { now: NOW });
  assert.deepEqual(result.items, []);
  assert.deepEqual(result.invalid_visited, []);
});

test("no candidate projects short-circuits with invalid_visited for all refs", async () => {
  const client = clientFor(baseHandlers());
  const result = await queryHomeResume(client, "7", {
    now: NOW,
    visited: [{ projectId: "9", kind: "document", entityId: "1" }],
  });
  assert.deepEqual(result.items, []);
  assert.deepEqual(result.invalid_visited, [{ project_id: "9", kind: "document", entity_id: "1" }]);
});

test("range-invalid refs echo in invalid_visited while valid refs still resolve", async () => {
  const client = clientFor(baseHandlers({
    projects: [{ id: 5, name: "P5", last_activity_at: null }],
    visitedTasks: [{ id: 9, project_id: 5, title: "wip", updated_at: "2026-10-05T00:00:00Z" }],
  }));
  const result = await queryHomeResume(client, "7", {
    now: NOW,
    visited: [{ projectId: "5", kind: "task", entityId: "9" }],
    invalidVisited: [{ project_id: "5", kind: "task", entity_id: "9223372036854775808" }],
  });
  assert.equal(result.items[0].resume.kind, "last_opened");
  assert.equal(result.items[0].resume.task_id, "9");
  assert.deepEqual(result.invalid_visited, [
    { project_id: "5", kind: "task", entity_id: "9223372036854775808" },
  ]);
});

test("visited memo freshness uses updated_at, not created_at", async () => {
  const client = clientFor(baseHandlers({
    projects: [
      { id: 1, name: "P1", last_activity_at: "2026-10-04T00:00:00Z" },
      { id: 2, name: "P2", last_activity_at: "2026-10-04T00:00:00Z" },
      { id: 3, name: "P3", last_activity_at: "2026-10-04T00:00:00Z" },
      { id: 5, name: "P5", last_activity_at: null },
    ],
    remaining: [
      { project_id: 1, count: 1 }, { project_id: 2, count: 1 },
      { project_id: 3, count: 1 }, { project_id: 5, count: 1 },
    ],
    visitedMemos: [{ id: 9, project_id: 5, title: "edited memo", updated_at: "2026-10-05T00:00:00Z" }],
  }));
  const result = await queryHomeResume(client, "7", {
    now: NOW,
    visited: [{ projectId: "5", kind: "memo", entityId: "9" }],
  });
  assert.equal(result.items[0].project_id, "5");
  assert.equal(result.items[0].last_activity_at, "2026-10-05T00:00:00Z");
  const memoCall = client.calls.find(({ sql }) => VISITED_MEMO.test(sql));
  assert.match(memoCall.sql, /m\.updated_at/);
  assert.doesNotMatch(memoCall.sql, /m\.created_at AS updated_at/);
});

test("caller-owned memo capture refreshes project activity even without a suggested memo", async () => {
  const client = clientFor(baseHandlers({
    projects: [
      { id: 1, name: "P1", last_activity_at: "2026-10-04T00:00:00Z" },
      { id: 2, name: "P2", last_activity_at: null },
      { id: 3, name: "P3", last_activity_at: "2026-10-04T00:00:00Z" },
      { id: 4, name: "P4", last_activity_at: "2026-10-04T00:00:00Z" },
    ],
    remaining: [
      { project_id: 1, count: 1 }, { project_id: 2, count: 1 },
      { project_id: 3, count: 1 }, { project_id: 4, count: 1 },
    ],
    memoActivity: [{ project_id: 2, latest_at: "2026-10-05T00:00:00Z" }],
  }));
  const result = await queryHomeResume(client, "7", { now: NOW });
  assert.equal(result.items[0].project_id, "2");
  assert.equal(result.items[0].last_activity_at, "2026-10-05T00:00:00Z");
  const memoCall = client.calls.find(({ sql }) => MEMO_ACTIVITY.test(sql));
  assert.doesNotMatch(memoCall.sql, /status = 'suggested'/);
  assert.match(memoCall.sql, /m\.user_id = \$2::bigint/);
});

test("last_activity_at ranks items by the freshest signal and caps at 3", async () => {
  const client = clientFor(baseHandlers({
    projects: [
      { id: 1, name: "P1", last_activity_at: "2026-10-01T00:00:00Z" },
      { id: 2, name: "P2", last_activity_at: "2026-10-02T00:00:00Z" },
      { id: 3, name: "P3", last_activity_at: null },
      { id: 4, name: "P4", last_activity_at: null },
    ],
    remaining: [
      { project_id: 1, count: 1 }, { project_id: 2, count: 1 },
      { project_id: 3, count: 1 }, { project_id: 4, count: 1 },
    ],
    taskEvents: [{ project_id: 3, latest_at: "2026-10-05T00:00:00Z" }],
    docActivity: [{ project_id: 4, latest_at: "2026-10-04T00:00:00Z" }],
  }));
  const result = await queryHomeResume(client, "7", { now: NOW });
  assert.deepEqual(result.items.map((item) => item.project_id), ["3", "4", "2"]);
  assert.equal(result.items[0].last_activity_at, "2026-10-05T00:00:00Z");
});
