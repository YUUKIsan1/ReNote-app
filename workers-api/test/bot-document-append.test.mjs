// flag, scope and input contract for the append-only Bot tools (no database).
import assert from "node:assert/strict";
import test from "node:test";
import { mcpDocumentAppendEnabled } from "../src/bot-controls.ts";
import { availableBotScopes, BOT_SCOPES, validBotScopes } from "../src/bot-auth.ts";
import { sheetAppendSchema, linkedSheetAppendSchema, sectionAppendSchema, appendedSection, runBotAppend, BotWriteError } from "../src/bot-writes.ts";
import { readDocumentSheetShape } from "../src/document-sheets.ts";

const write = { MCP_ENABLED: "true", MCP_WRITE_ENABLED: "true", MCP_AUDIT_POLICY_APPROVED: "true", MCP_RATE_WRITE: { limit: async () => ({ success: true }) } };

test("MCP_DOCUMENT_APPEND_ENABLED counts only as exactly \"true\" on top of the write plane", () => {
  assert.equal(mcpDocumentAppendEnabled({ ...write, MCP_DOCUMENT_APPEND_ENABLED: "true" }), true);
  for (const value of [undefined, "", "false", "TRUE", "True", "1", " true", "yes"])
    assert.equal(mcpDocumentAppendEnabled({ ...write, MCP_DOCUMENT_APPEND_ENABLED: value }), false, String(value));
  for (const off of [{ MCP_ENABLED: "false" }, { MCP_WRITE_ENABLED: "false" }, { MCP_AUDIT_POLICY_APPROVED: "false" }, { MCP_RATE_WRITE: undefined }])
    assert.equal(mcpDocumentAppendEnabled({ ...write, MCP_DOCUMENT_APPEND_ENABLED: "true", ...off }), false, JSON.stringify(off));
});

test("documents:append is advertised only when enabled and is a valid eighth stored scope", () => {
  assert.ok(!availableBotScopes({ ...write }).includes("documents:append"));
  assert.ok(availableBotScopes({ ...write, MCP_DOCUMENT_APPEND_ENABLED: "true" }).includes("documents:append"));
  assert.equal(BOT_SCOPES[7], "documents:append");
  assert.equal(BOT_SCOPES.length, 9);
  assert.ok(validBotScopes([...BOT_SCOPES]));
  assert.ok(!validBotScopes(["documents:append", "documents:append"]));
});

test("append inputs are bounded: 1-20 rows, 200-char single-line heading, 16KiB body, strict fields", () => {
  const base = { request_id: crypto.randomUUID(), document_id: "1", expected_revision: 0, rows: [{ a: "x" }] };
  assert.ok(sheetAppendSchema.parse(base));
  for (const bad of [{ rows: [] }, { rows: Array.from({ length: 21 }, () => ({ a: "x" })) }, { rows: [{}] }, { expected_revision: -1 },
    { document_id: "0" }, { bot_request_id: crypto.randomUUID() }, { rows: [{ a: { nested: true } }] }, { rows: [{ a: Infinity }] }])
    assert.throws(() => sheetAppendSchema.parse({ ...base, ...bad }), JSON.stringify(bad));
  assert.ok(linkedSheetAppendSchema.parse({ ...base, bot_request_id: crypto.randomUUID() }));
  const section = { request_id: crypto.randomUUID(), document_id: "1", expected_version: "1:2026-12-02T00:00:00.000000Z", heading: "台本", body: "本文" };
  assert.ok(sectionAppendSchema.parse(section));
  for (const bad of [{ heading: "" }, { heading: "a\nb" }, { heading: "x".repeat(201) }, { body: "" }, { body: "あ".repeat(5462) }, { expected_version: "v1" }, { publish: true }])
    assert.throws(() => sectionAppendSchema.parse({ ...section, ...bad }), JSON.stringify(bad));
  assert.ok(sectionAppendSchema.parse({ ...section, body: "x".repeat(16384) }));
  assert.equal(appendedSection("見出し", "本文"), "\n\n## 見出し\n\n本文");
});

test("append_sheet_rows rejects a legacy published sheet before any mutation", async () => {
  // Current SQL forbids publishing sheets. Exercise the application guard too,
  // without weakening that constraint in the real database suite.
  const calls = [];
  const client = { async query(sql) {
    if (sql.includes("AS lineage")) return { rows: [{lineage:false}] };
    calls.push(sql);
    if (sql.includes("SELECT d.content_format")) return { rows: [{ content_format: "sheet", publication_status: "published" }] };
    if (/SAVEPOINT|pg_advisory_xact_lock|FROM bot_write_receipts/.test(sql)) return { rows: [] };
    assert.fail(`Unexpected query: ${sql}`);
  } };
  const actor = { kind: "bot", userId: "1", connectionId: crypto.randomUUID(), scopes: ["documents:append"] };
  await assert.rejects(runBotAppend(client, actor, "append_sheet_rows", {
    document_id: "1", request_id: crypto.randomUUID(), expected_revision: 0, rows: [{ title: "拒否" }],
  }, crypto.randomUUID(), new AbortController().signal), error => error instanceof BotWriteError && error.code === "status_not_allowed");
  assert.ok(calls.includes("ROLLBACK TO SAVEPOINT bot_write"));
  assert.equal(calls.some(sql => /^(UPDATE|INSERT|DELETE)/.test(sql)), false);
});

test("sheet shape fallback never hides a database or permission failure", async () => {
  const failure = new Error("fixture permission denied");
  const client = { async query(sql) {
    if (sql.includes("set_config")) return { rows: [] };
    if (sql.includes("to_regclass")) return { rows: [{ ready: true }] };
    throw failure;
  } };
  await assert.rejects(readDocumentSheetShape(client, "1", "2"), error => error === failure);
});
