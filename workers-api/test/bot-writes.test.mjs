import assert from "node:assert/strict";
import test from "node:test";
import {
  botWriteHint, BotWriteError, LinkedRequestIdMismatch, linkedRequestIdHint,
  draftWriteSchema,
  statusWriteSchema,
  botWritesEnabled,
} from "../src/bot-writes.ts";
const request_id = crypto.randomUUID();
const task = {
  request_id,
  task_id: "1",
  expected_version: "123:2026-10-19T10:20:30.123456Z",
  status: "pending",
};
test("Bot writes are disabled without both explicit release gates and dedicated limiter", () => {
  for (const env of [
    {},
    { MCP_WRITE_ENABLED: "true" },
    { MCP_WRITE_ENABLED: "true", MCP_AUDIT_POLICY_APPROVED: "true" },
    { MCP_WRITE_ENABLED: "true", MCP_AUDIT_POLICY_APPROVED: "true", MCP_RATE_WRITE: {} },
  ])
    assert.equal(botWritesEnabled(env), false);
  assert.equal(
    botWritesEnabled({
      MCP_ENABLED: "true",
      MCP_WRITE_ENABLED: "true",
      MCP_AUDIT_POLICY_APPROVED: "true",
      MCP_RATE_WRITE: {},
    }),
    true,
  );
});
test("strict Bot write inputs reject approval/publication/mass assignment and oversized UTF-8", () => {
  assert.ok(statusWriteSchema.safeParse(task).success);
  for (const change of [
    { status: "approved" },
    { status: "waiting_approval" },
    { statusOptionId: "3" },
    { user_id: "9" },
    { expected_version: "2026-10-19" },
    { task_id: "9223372036854775808" },
    { task_id: "PRIVATE_INVALID_ID" },
    { task_id: "1e3" },
    { request_id: "abc" },
  ])
    assert.equal(
      statusWriteSchema.safeParse({ ...task, ...change }).success,
      false,
    );
  const draft = { request_id, title: "  title  ", body: "draft" };
  assert.equal(draftWriteSchema.parse(draft).title, "title");
  assert.ok(
    draftWriteSchema.safeParse({ ...draft, body: "a".repeat(65536) }).success,
  );
  for (const change of [
    { title: " " },
    { title: "a".repeat(201) },
    { body: "あ".repeat(22000) },
    { publication_status: "published" },
    { source_task_id: "2" },
    { project_id: "01" },
    { project_id: "PRIVATE_INVALID_PROJECT" },
    { approved_at: "now" },
  ])
    assert.equal(
      draftWriteSchema.safeParse({ ...draft, ...change }).success,
      false,
    );
});

test("recovery hints neither invent read permissions nor replace the linked ID guidance", () => {
  const none = { tasks: false, documents: false, received: false };
  for (const [tool, code] of [["set_task_status","version_conflict"],["append_sheet_rows","invalid_rows"],
    ["append_document_section","version_conflict"],["create_document_draft","request_expired"]]) {
    const hint = botWriteHint(new BotWriteError(code), tool, none);
    assert.match(hint, /利用者/);
    assert.doesNotMatch(hint, /get_document|list_tasks|list_bot_requests/);
  }
  assert.equal(botWriteHint(new LinkedRequestIdMismatch(), "create_document_draft", { ...none, received: true }), linkedRequestIdHint);
  assert.equal(botWriteHint(new BotWriteError("target_unavailable"), "set_task_status", none), undefined);
});
