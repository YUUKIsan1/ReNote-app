import assert from "node:assert/strict";
import test from "node:test";
import {
  taskReadSchema,
  resumeReadSchema,
  queryBotTasks,
} from "../src/bot-reads.ts";

test("Bot read schemas bound filters, IDs, pagination and reject unknown fields", () => {
  assert.deepEqual(taskReadSchema.parse({}), { limit: 20 });
  for (const value of [
    { limit: 0 },
    { limit: 51 },
    { limit: 1.2 },
    { limit: "20" },
    { status: "done" },
    { project_id: "01" },
    { project_id: "abc" },
    { project_id: "1.2" },
    { project_id: "1;DROP" },
    { project_id: "１" },
    { project_id: "9223372036854775808" },
    { user_id: "1" },
    { cursor: "x".repeat(2049) },
  ])
    assert.equal(taskReadSchema.safeParse(value).success, false);
  assert.equal(
    taskReadSchema.safeParse({ project_id: "9223372036854775807", limit: 50 })
      .success,
    true,
  );
  assert.equal(resumeReadSchema.safeParse({ visited: [] }).success, false);
});

test("Bot Task reads require the scope and pass owner filters and hard LIMIT into SQL", async () => {
  const calls = [];
  const session = {
    kind: "bot",
    userId: "42",
    subject: crypto.randomUUID(),
    connectionId: crypto.randomUUID(),
    scopes: ["tasks:read"],
  };
  const client = {
    async query(sql, values) {
      if (sql.includes("AS lineage")) return { rows: [{lineage:false}] };
      calls.push({ sql, values });
      return {
        rows: [
          {
            id: "1",
            title: "task",
            status: "pending",
            project_id: null,
            scheduled_at: null,
            version: "snapshot",
            truncated: false,
          },
        ],
      };
    },
  };
  const result = await queryBotTasks(client, session, taskReadSchema.parse({}));
  assert.equal(result.items[0].id, "1");
  assert.match(calls[0].sql, /t\.user_id = \$1/);
  assert.match(calls[0].sql, /p\.user_id = \$1/);
  assert.ok(calls[0].values.includes(21));
  assert.equal(result.has_more, false);
  assert.deepEqual(Object.keys(result.items[0]), [
    "id",
    "title",
    "status",
    "project_id",
    "scheduled_at",
    "version",
  ]);
  let queried = false;
  await assert.rejects(
    queryBotTasks(
      {
        async query() {
          queried = true;
        },
      },
      { ...session, scopes: ["resume:read"] },
      taskReadSchema.parse({}),
    ),
  );
  assert.equal(queried, false);
});
