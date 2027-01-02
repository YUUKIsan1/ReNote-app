import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { availableBotScopes, validBotScopes } from "../src/bot-auth.ts";
import { assignedBotRequestCreateSchema, botRequestAssigneesEnabled, botRequestCreateSchema, botRequestReadSchema, queryBotRequests, listBrowserBotAssignees } from "../src/bot-requests.ts";
import { draftWriteSchema, linkedDraftWriteSchema, statusWriteSchema } from "../src/bot-writes.ts";
import { requestFingerprint } from "../src/idempotency.ts";
const input = () => ({client_operation_id:crypto.randomUUID(),connection_id:crypto.randomUUID(),source_kind:"task",source_id:"12",expected_source_version:"12:2026-11-07T00:00:00.000001Z",operation:"create_document_draft",instruction:"下書きを作成する"});
test("assignee selection stays off unless the flag is exactly true, and the plain schema rejects it", () => {
  assert.equal(botRequestAssigneesEnabled({}), false);
  assert.equal(botRequestAssigneesEnabled({ BOT_REQUEST_ASSIGNEES_ENABLED: "TRUE" }), false);
  assert.equal(botRequestAssigneesEnabled({ BOT_REQUEST_ASSIGNEES_ENABLED: "true" }), true);
  assert.equal(botRequestCreateSchema.safeParse({ ...input(), assignee_slot: "grok" }).success, false);
  assert.equal(assignedBotRequestCreateSchema.safeParse(input()).success, false);
  assert.equal(assignedBotRequestCreateSchema.safeParse({ ...input(), assignee_slot: "other" }).success, false);
  assert.equal(assignedBotRequestCreateSchema.safeParse({ ...input(), assignee_slot: "reno" }).success, true);
});

test("assignee SQL keeps one connection on one slot and does not grant public delete", () => {
  const sql = readFileSync(new URL("../sql/add-bot-assignee-routes-production.sql", import.meta.url), "utf8");
  assert.match(sql, /UNIQUE \(connection_id\)/);
  assert.match(sql, /assignee_slot IS NULL OR assignee_slot IN \('grok','reno','cos'\)/);
  assert.match(sql, /GRANT SELECT, INSERT, UPDATE ON public\.bot_assignee_routes/);
  assert.match(sql, /ALTER EVENT TRIGGER renote_rls_on_create_table DISABLE/);
  assert.match(sql, /WHEN 'O' THEN ALTER EVENT TRIGGER renote_rls_on_create_table ENABLE;/);
  assert.match(sql, /REVOKE ALL \(%s\) ON public\.bot_assignee_routes FROM PUBLIC/);
  assert.doesNotMatch(sql, /GRANT ALL|DISABLE ROW LEVEL SECURITY|bot_request\.saved/i);
});

test("request pages filter assignee routes only when that flag is on", async () => {
  const sql = [];
  const client = { async query(text) { sql.push(text); return { rows: [] }; } };
  const session = { kind: "bot", userId: "7", connectionId: crypto.randomUUID() };
  const read = botRequestReadSchema.parse({ view: "pending" });
  await queryBotRequests(client, session, read, null);
  await queryBotRequests(client, session, read, null, { assignees: true });
  assert.doesNotMatch(sql[0], /assignee_slot/);
  assert.match(sql.join("\n"), /bot_assignee_routes/);
  assert.doesNotMatch(sql.join("\n"), /UPDATE|INSERT/i);
});

test("request creation is strict and cannot accept owner, snapshot, result or arbitrary write operations", () => {
  for (const patch of [{user_id:"2"},{snapshot:"private"},{result_id:"5"},{operation:"publish"},{source_id:"0"},{source_id:"not-an-id"},{source_id:"9223372036854775808"}])
    assert.equal(botRequestCreateSchema.safeParse({...input(),...patch}).success,false);
});
test("request text uses UTF-8 byte limits and requires a source version", () => {
  assert.equal(botRequestCreateSchema.safeParse({...input(),instruction:"あ".repeat(1366)}).success,false);
  assert.equal(botRequestCreateSchema.safeParse({...input(),instruction:" ",expected_source_version:"bad"}).success,false);
  assert.equal(botRequestCreateSchema.parse(input()).include_source_text,false);
});
test("only Task status requests accept and require pending/in_progress as their intended state", () => {
  for (const patch of [{target_status:"pending"},{operation:"set_task_status"},{operation:"set_task_status",target_status:"approved"},{operation:"set_task_status",source_kind:"document",target_status:"pending"}])
    assert.equal(botRequestCreateSchema.safeParse({...input(),...patch}).success,false);
  assert.equal(botRequestCreateSchema.safeParse({...input(),operation:"set_task_status",target_status:"in_progress"}).success,true);
});

test("the request scope is advertised only behind its flag and does not alter a stored grant", () => {
  const stored = ["tasks:read", "resume:read", "documents:draft:create", "tasks:status:update"];
  const env = { MCP_ENABLED: "true", MCP_READ_ENABLED: "true", MCP_WRITE_ENABLED: "true", MCP_AUDIT_POLICY_APPROVED: "true", MCP_RATE_WRITE: {} };
  assert.deepEqual(availableBotScopes(env), stored);
  assert.deepEqual(availableBotScopes({ ...env, MCP_BOT_REQUESTS_ENABLED: "false" }), stored);
  assert.deepEqual(availableBotScopes({ ...env, MCP_BOT_REQUESTS_ENABLED: "true" }), [...stored, "bot_requests:read"]);
  assert.equal(validBotScopes(stored), true);
  assert.equal(validBotScopes([...stored, "bot_requests:read"]), true);
  assert.equal(validBotScopes([...stored, "tasks:read"]), false);
  assert.deepEqual(stored, ["tasks:read", "resume:read", "documents:draft:create", "tasks:status:update"]);
});

test("flag-off write schemas reject bot_request_id instead of ignoring it", () => {
  const body = { request_id: crypto.randomUUID(), title: "下書き", body: "本文", bot_request_id: crypto.randomUUID() };
  assert.throws(() => draftWriteSchema.parse(body));
  assert.throws(() => statusWriteSchema.parse({ request_id: body.request_id, task_id: "12", expected_version: "12:2026-11-07T00:00:00.000001Z", status: "pending", bot_request_id: body.bot_request_id }));
});

test("a write without bot_request_id keeps the previous fingerprint", () => {
  const body = { request_id: crypto.randomUUID(), title: "下書き", body: "本文ではない" };
  const plain = draftWriteSchema.parse(body);
  const linked = linkedDraftWriteSchema.parse(body);
  assert.equal("bot_request_id" in linked, false);
  assert.equal(requestFingerprint({ tool: "create_document_draft", input: plain }), requestFingerprint({ tool: "create_document_draft", input: linked }));
  assert.notEqual(requestFingerprint({ tool: "create_document_draft", input: linked }), requestFingerprint({ tool: "create_document_draft", input: { ...linked, bot_request_id: crypto.randomUUID() } }));
});

test("only missing assignee storage retries the connection-scoped list", async () => {
  const session = { kind: "bot", userId: "7", connectionId: crypto.randomUUID() };
  for (const code of ["42703", "42P01", "42501", "57014"]) {
    const error = Object.assign(new Error("fixture"), { code });
    const calls = [];
    const client = { async query(sql, params) {
      if (sql.includes("pg_attribute")) return { rows: [] };
      if (!sql.startsWith("SELECT")) {
        calls.push(sql);
        return { rows: [] };
      }
      assert.match(sql, /user_id=\$1::bigint AND connection_id=\$2::uuid/);
      assert.deepEqual(params, ["7", session.connectionId, "pending", null, null, 21]);
      if (sql.includes("bot_assignee_routes")) {
        calls.push("assigned");
        throw error;
      }
      calls.push("fallback");
      return { rows: [{ id: "fixture", instruction: "test" }] };
    } };
    const read = queryBotRequests(client, session, botRequestReadSchema.parse({}), null, { assignees: true });
    const start = ["SAVEPOINT bot_assignee_optional", "assigned"];
    if (code === "42703" || code === "42P01") {
      const { items } = await read;
      assert.deepEqual(items.map(item => item.id), ["fixture"]);
      assert.ok(items[0].instruction === "test");
      assert.deepEqual(calls, [...start, "ROLLBACK TO SAVEPOINT bot_assignee_optional",
        "RELEASE SAVEPOINT bot_assignee_optional", "fallback"]);
    } else {
      await assert.rejects(read, e => e === error);
      assert.deepEqual(calls, start);
    }
  }
});

test("failed schema probes stop the list instead of assuming legacy storage", async () => {
  const session = { kind: "bot", userId: "7", connectionId: crypto.randomUUID() };
  for (const probe of ["AS lineage", "AS references_ready"]) {
    const error = Object.assign(new Error("fixture"), { code: "42501" });
    const client = { async query(sql) {
      assert.match(sql, /pg_attribute/);
      if (sql.includes(probe)) throw error;
      return { rows: [] };
    } };
    await assert.rejects(queryBotRequests(client, session, botRequestReadSchema.parse({}), null), e => e === error);
  }
});

test("request pages keep the full instruction and mark a shortened attachment", async () => {
  const sql = [];
  const snapshot = "\"".repeat(20000);
  const instruction = "全文の指示";
  const row = (n) => ({ id: crypto.randomUUID(), operation: "create_document_draft", source_kind: "task", source_id: "12", source_href: "/tasks/12", source_version: "12:2026-11-07T00:00:00.000001Z", instruction, source_snapshot: snapshot, target_status: null, write_request_id: crypto.randomUUID(), state: "pending", expires_at: "2026-11-14T00:00:00.000000Z", cursor_at: `2026-11-07T00:00:0${n}.000000Z` });
  const page = await queryBotRequests({ async query(text) { sql.push(text); return { rows: [row(1), row(2), row(3)] }; } }, { kind: "bot", userId: "7", connectionId: crypto.randomUUID() }, botRequestReadSchema.parse({ view: "pending" }), null);
  assert.equal(page.has_more, true);
  assert.equal(page.items.length < 3, true);
  assert.equal(page.items[0].instruction, instruction);
  assert.equal(page.items[0].source_snapshot_truncated, true);
  assert.equal(page.items[0].source_snapshot_bytes, snapshot.length);
  assert.equal(snapshot.startsWith(page.items[0].source_snapshot ?? ""), true);
  assert.ok((page.items[0].source_snapshot ?? "").length < snapshot.length);
  assert.match(sql[0], /^SELECT/);
  assert.doesNotMatch(sql.join("\n"), /UPDATE|INSERT/i);
});

test("Bot actors cannot use the browser repository or start its transaction",async()=>{
 const {listBrowserBotRequests}=await import("../src/bot-requests.ts");
 const client={query:()=>{throw Error("must not query")}};
 await assert.rejects(listBrowserBotRequests(client,{kind:"bot",subject:crypto.randomUUID()}),e=>e.message==="Unauthorized");
});


test("settings choices use the browser owner and subject without reading a source or writing", async () => {
  const calls = [];
  const subject = crypto.randomUUID();
  const client = { async query(text, params) {
    calls.push({ text, params });
    if (text.includes("SELECT u.id::text FROM users")) return { rows: [{ id: "7" }] };
    return { rows: [] };
  } };
  assert.deepEqual(await listBrowserBotAssignees(client, { kind: "browser", subject }, { muse: true }), { connections: [], assignees: [] });
  for (const call of calls.filter(c => c.text.includes("FROM bot_connections") || c.text.includes("FROM (VALUES"))) {
    assert.deepEqual(call.params, ["7", subject]);
    assert.match(call.text, /supabase_subject=\$2::uuid/);
    assert.match(call.text, /revoked_at IS NULL AND c?\.?expires_at>clock_timestamp/);
  }
  assert.equal(calls.filter(c => c.params?.[0] === "7").length, 2);
  assert.doesNotMatch(calls.map(c => c.text).join("\n"), /FROM tasks|FROM documents|INSERT|UPDATE|DELETE/);
  assert.equal(calls.at(-1).text, "COMMIT");
  const count = calls.length;
  await assert.rejects(listBrowserBotAssignees(client, { kind: "bot", subject }));
  assert.equal(calls.length, count);
});

function assertRequestFields(item, { completed = false, conversations = false, sent = false } = {}) {
  const fields = [
    "id", "operation", "source_kind", "source_id", "source_href", "source_version", "instruction",
    "source_snapshot", "source_snapshot_bytes", "source_snapshot_truncated", "project_id", "target_status",
    "write_request_id", "state", "expires_at",
  ];
  if (completed) fields.push("result_id", "result_status");
  if (conversations) {
    fields.push("request_mode", "due_at", "conversation_id", "reply_to_request_id");
    if (!sent) fields.push("reply_to_result_id");
  }
  assert.deepEqual(Object.keys(item).sort(), fields.sort());
}

test("received completed requests expose results, pending keeps its original shape", async () => {
  const session = { kind: "bot", userId: "7", connectionId: crypto.randomUUID() };
  for (const direction of [undefined, "received"]) {
    for (const view of ["pending", "completed"]) {
      const rows = [
        { operation: "create_document_draft", result_id: "14", result_status: "draft" },
        { operation: "set_task_status", result_id: "9", result_status: "in_progress" },
        { operation: "create_document_draft", result_id: null, result_status: "draft" },
      ];
      const client = { async query(sql, params) {
        if (sql.includes("AS lineage")) return { rows: [{lineage:false}] };
        if (sql.includes("FROM pg_attribute")) return { rows: [{ ready:false, references_ready:true }] };
        assert.match(sql, /user_id=\$1::bigint AND connection_id=\$2::uuid/);
        assert.match(sql, /NOT d.protection_enabled AND d.closed_at IS NULL/);
        if (view === "completed") {
          assert.match(sql, /result\.closed_at IS NULL/);
          assert.match(sql, /result\.project_id IS NOT DISTINCT FROM bot_requests\.project_id/);
        }
        assert.deepEqual(params.slice(0, 3), ["7", session.connectionId, view]);
        return { rows };
      } };
      const { items } = await queryBotRequests(client, session, { view, direction, limit: 20 }, null);
      assert.equal(items.length, rows.length);
      for (const [i, item] of items.entries()) {
        assertRequestFields(item, { completed: view === "completed" });
        if (view === "completed") {
          assert.equal(item.result_id, rows[i].result_id);
          assert.equal(item.result_status, rows[i].result_status);
        }
      }
    }
  }
});

test("reply IDs are received-only, with snapshot shrinking and cursor based on the last returned row", async () => {
  const session = { kind: "bot", userId: "7", connectionId: crypto.randomUUID(), scopes: ["bot_requests:create"] };
  const instruction = '"'.repeat(4096);
  const snapshot = "📄" + '"'.repeat(16_380);
  const rows = [2, 1].map(n => ({ id: crypto.randomUUID(), cursor_at: `2026-11-07T00:00:00.00000${n}Z`, instruction,
    source_snapshot: snapshot, reply_to_request_id: crypto.randomUUID(), reply_to_result_id: "123" }));
  let probes = 0;
  const client = { async query(text, params) {
    if (text.includes("pg_attribute")) {
      probes++;
      return { rows: [{ lineage: false, ready: true, references_ready: true }] };
    }
    if (text.includes("requester_connection_id=")) {
      assert.match(text, /NULL::text AS source_snapshot/);
      assert.doesNotMatch(text, /reply_to_result_id|live_references/);
      return { rows: rows.map(row => ({ ...row, source_snapshot: null })) };
    }
    assert.match(text, /parent\.state='completed'/);
    assert.deepEqual(params.slice(3), params[4] ? [rows[0].cursor_at, rows[0].id, 21] : [null, null, 21]);
    return { rows: params[4] ? rows.slice(1) : rows };
  } };
  const read = (cursor, sent = false, conversations = true) => queryBotRequests(client, session, {
    view: sent ? "completed" : "pending", direction: sent ? "sent" : "received", limit: 20,
  }, cursor, { conversations, delegation: true });
  const first = await read(null);
  assert.equal(first.has_more, true);
  assert.deepEqual(first.last, { id: rows[0].id, at: rows[0].cursor_at });
  const second = await read(first.last);
  assert.equal(second.has_more, false);
  for (const [index, page] of [first, second].entries()) {
    assert.equal(page.items.length, 1);
    const [item] = page.items;
    assert.equal(item.id, rows[index].id);
    assertRequestFields(item, { conversations: true });
    assert.equal(item.reply_to_result_id, "123");
    assert.ok(item.instruction === instruction);
    assert.equal(item.source_snapshot_truncated, true);
    assert.equal(item.source_snapshot_bytes, 16_384);
    assert.ok(item.source_snapshot && snapshot.startsWith(item.source_snapshot) && item.source_snapshot.length < snapshot.length);
    const text = JSON.stringify({ items: page.items, next_cursor: page.has_more ? "a".repeat(512) : null });
    const response = { jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text }] } };
    assert.ok(Buffer.byteLength(JSON.stringify(response)) <= 64 * 1024);
  }
  for (const conversations of [false, true]) {
    probes = 0;
    const sent = await read(null, true, conversations);
    assert.equal(probes, conversations ? 2 : 1);
    assert.equal(sent.items.length, rows.length);
    for (const [index, item] of sent.items.entries()) {
      assertRequestFields(item, { completed: true, conversations, sent: true });
      if (conversations) assert.equal(item.reply_to_request_id, rows[index].reply_to_request_id);
      assert.equal(item.source_snapshot, null);
      assert.equal(item.source_snapshot_bytes, 0);
      assert.equal(item.source_snapshot_truncated, false);
    }
  }
});
