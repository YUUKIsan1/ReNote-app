import assert from "node:assert/strict";
import test from "node:test";
import {
  createProjectStatusOption, deleteProjectStatusOption, listProjectStatusOptions, ProjectStatusOptionOrderError,
  ProjectStatusOptionValidationError, reorderProjectStatusOptions, updateProjectStatusOption,
} from "../src/project-status-options.ts";
import { ProjectForbiddenError, ProjectNotFoundError } from "../src/projects.ts";

function clientWith(rows = {}) {
  const calls = [];
  return { calls, async query(text, values) {
    calls.push({ text, values });
    if (text.includes("FROM projects p")) return { rows: rows.project ?? [{ id: "3", user_id: "7" }] };
    if (text.includes("SELECT EXISTS")) return { rows: [{ exists: rows.keyExists ?? false }] };
    if (text.includes("INSERT INTO project_status_options")) return { rows: [rows.option ?? {
      id: "91", key: "status", name: "レビュー", category: "in_progress", color: "purple", position: 0, canonical_status: "in_progress",
    }] };
    if (text.includes("FROM project_status_options") && text.includes("id = $2")) return { rows: rows.option === null ? [] : [rows.option ?? {
      id: "91", key: "custom", name: "レビュー", category: "in_progress", color: "purple", position: 2, canonical_status: "in_progress",
    }] };
    if (text.includes("FROM project_status_options") && text.includes("ANY")) return { rows: rows.options ?? [] };
    if (text.includes("FROM project_status_options") && text.includes("ORDER BY")) return { rows: rows.options ?? [] };
    if (text.includes("UPDATE project_status_options") && text.includes("RETURNING")) return { rows: [rows.updated ?? {
      id: "91", key: "custom", name: "レビュー", category: "complete", color: "purple", position: 2, canonical_status: "in_progress",
    }] };
    return { rows: [] };
  } };
}

test("status option read is owner-only and ordered", async () => {
  const option = { id: "91", key: "review", name: "レビュー", category: "in_progress", color: "purple", position: 2, canonical_status: "in_progress" };
  const client = clientWith({ options: [option] });
  assert.deepEqual(await listProjectStatusOptions(client, "7", "3"), { status_options: [option] });
  assert.match(client.calls[1].text, /ORDER BY position, id/);
  const member = clientWith({ project: [{ user_id: "8" }] });
  await assert.rejects(listProjectStatusOptions(member, "7", "3"), ProjectForbiddenError);
});

test("status option creation assigns a unique key and category-derived canonical status", async () => {
  const client = clientWith();
  const result = await createProjectStatusOption(client, "7", "3", { name: "レビュー", category: "in_progress", color: "purple" });
  const insert = client.calls.find((call) => call.text.includes("INSERT INTO project_status_options"));
  assert.deepEqual(insert.values, ["3", "status", "レビュー", "in_progress", "purple", "in_progress", 0]);
  assert.equal(result.status_option.canonical_status, "in_progress");
  assert.equal(client.calls.at(-1).text, "COMMIT");
});

test("status option update preserves key and canonical status", async () => {
  const client = clientWith();
  const result = await updateProjectStatusOption(client, "7", "3", "91", { category: "complete" });
  const update = client.calls.find((call) => call.text.includes("UPDATE project_status_options") && call.text.includes("RETURNING"));
  assert.deepEqual(update.values, ["91", "レビュー", "complete", "purple", 2]);
  assert.equal(result.status_option.canonical_status, "in_progress");
});

test("status option reorder rejects foreign or duplicate ids before updating", async () => {
  const client = clientWith({ options: [{ id: "91" }] });
  await assert.rejects(reorderProjectStatusOptions(client, "7", "3", ["91", "99"]), ProjectStatusOptionOrderError);
  assert.equal(client.calls.some((call) => call.text.includes("SET position")), false);
  assert.equal(client.calls.at(-1).text, "ROLLBACK");
});

test("status option deletion nullifies task references before deleting", async () => {
  const client = clientWith();
  await deleteProjectStatusOption(client, "7", "3", "91");
  const writes = client.calls.filter((call) => /^(UPDATE tasks|DELETE FROM)/.test(call.text.replace(/^\s+/, "")));
  assert.match(writes[0].text, /UPDATE tasks SET project_status_option_id = NULL/);
  assert.match(writes[1].text, /DELETE FROM project_status_options/);
});

test("status option writes reject members and invalid values without mutation", async () => {
  const member = clientWith({ project: [{ id: "3", user_id: "8" }] });
  await assert.rejects(createProjectStatusOption(member, "7", "3", { name: "X", category: "todo" }), ProjectForbiddenError);
  const missing = clientWith({ project: [] });
  await assert.rejects(createProjectStatusOption(missing, "7", "3", { name: "X", category: "todo" }), ProjectNotFoundError);
  const invalid = clientWith();
  await assert.rejects(createProjectStatusOption(invalid, "7", "3", { name: " ", category: "todo" }), ProjectStatusOptionValidationError);
  assert.equal(invalid.calls.some((call) => call.text.includes("INSERT INTO")), false);
});
