import { syncNotion } from "../src/notion-sync.ts";
import { encryptIntegrationToken } from "../src/integration-token-codec.ts";
import { readDocumentRevisions, restoreDocumentRevision } from "../src/document-revisions.ts";
import { DocumentConflictError, DocumentNotFoundError, updateDocument } from "../src/documents.ts";
import { changeProtection } from "../src/content-protection.ts";
// append_sheet_rows / append_document_section against real roles, RLS and the production SQL.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { makeAuthzDb, authzDbUrl, authzInitOnce, seedUser, seedProject, seedDocument } from "./helpers/authz-db.mjs";
import { useBotConnection } from "../src/bot-connections.ts";
import { runBotAppend, BotWriteError } from "../src/bot-writes.ts";
import { handleBotMcp } from "../src/bot-mcp.ts";
import { createSheetTemplate, sheetMarkdown, parseSheetData } from "../../shared/document-sheet.ts";

const READY = !!authzDbUrl();
const file = (name) => readFileSync(new URL(`../sql/${name}`, import.meta.url), "utf8");
const roles = ["renote_workers_writer", "renote_prod_workers_writer", "workers_reader", "renote_prod_workers_reader", "anon", "authenticated", "service_role"];
const writers = "renote_workers_writer,renote_prod_workers_writer";
const setup = `DO $$ DECLARE r text; BEGIN FOREACH r IN ARRAY ARRAY[${roles.map((r) => `'${r}'`).join(",")}] LOOP
  IF to_regrole(r) IS NULL THEN EXECUTE format('CREATE ROLE %I NOLOGIN NOSUPERUSER NOBYPASSRLS',r); END IF; END LOOP; END $$;
  GRANT USAGE ON SCHEMA public TO ${roles.join(",")};
  GRANT SELECT ON users,withdrawn_users,withdrawal_storage_cleanups,projects,tasks,documents TO ${writers};
  GRANT UPDATE(excerpt,updated_at) ON documents TO ${writers};
  GRANT USAGE,SELECT ON ALL SEQUENCES IN SCHEMA public TO ${writers};`;
const chain = ["product-events-lifecycle-production.sql", "create-bot-connections-production.sql", "create-bot-writes-production.sql",
  "audit-lifecycle-production.sql", "bot-refresh-reuse-production.sql", "create-bot-requests-production.sql",
  "add-bot-assignee-routes-production.sql", "add-muse-mcp-production.sql", "create-document-sheets-production.sql",
  "add-bot-document-append-production.sql", "add-content-protection-production.sql",
  "create-document-revisions-production.sql", "create-document-revisions-production.sql"];
const ALL = ["tasks:read", "documents:read", "documents:draft:create", "bot_requests:read", "documents:append"];

async function fixture(t, scopes = ALL) {
  const { client } = await makeAuthzDb();
  await authzInitOnce(client, "public._bot_document_append_fixture", setup + chain.map(file).join("\n"));
  t.after(async () => { await client.query("RESET ROLE"); client.release(); });
  const userId = await seedUser(client, "append_owner");
  const subject = (await client.query("SELECT supabase_id::text FROM users WHERE id=$1", [userId])).rows[0].supabase_id;
  const project = await seedProject(client, userId, "own");
  const id = crypto.randomUUID(), grant = crypto.randomUUID();
  await client.query(`INSERT INTO bot_connections(id,user_id,supabase_subject,client_id,provider_grant_id,scopes,expires_at)
    VALUES($1,$2,$3,'append-client',$4,$5::text[],clock_timestamp()+interval '1 day')`, [id, userId, subject, grant, scopes]);
  const token = { subject, connectionId: id, clientId: "append-client", providerGrantId: grant, issuer: "https://auth.example",
    resource: "https://worker.example/mcp", scopes, consentVersion: 1, expiresAt: Math.floor(Date.now() / 1000) + 300 };
  const sheetDoc = async (owner = userId, projectId = project) => {
    const template = createSheetTemplate("shot-list");
    const doc = (await client.query(`INSERT INTO documents(user_id,title,document_type,document_kind,post_format,publication_status,content_format,excerpt,project_id,generated_at,created_at,updated_at)
      VALUES($1,'Shot list','draft','knowledge','article','draft','sheet','',$2,NOW(),NOW(),NOW()) RETURNING id::text`, [owner, projectId])).rows[0].id;
    await client.query("INSERT INTO document_sheets(document_id,user_id,data) VALUES($1,$2,$3::jsonb)", [doc, owner, JSON.stringify(template)]);
    return { doc, columns: template.columns };
  };
  const pageDoc = async (owner = userId, body = "既存の本文\n二行目", status = "draft") => {
    const doc = await seedDocument(client, owner, { projectId: owner === userId ? project : null, publicationStatus: status });
    await client.query("UPDATE documents SET excerpt=$2 WHERE id=$1", [doc, body]);
    return doc;
  };
  const call = async (tool, args, opts = {}) => {
    await client.query("SET ROLE renote_prod_workers_writer");
    try {
      const outcome = await useBotConnection(client, opts.token ?? token, ["documents:append"], async (actor, c) => {
        try { return { result: await runBotAppend(c, actor, tool, args, crypto.randomUUID(), new AbortController().signal, undefined, { botRequestsEnabled: true, origins: ["https://app.example"] }) }; }
        catch (error) { if (error instanceof BotWriteError) return { error }; throw error; }
      });
      if (outcome.error) throw outcome.error;
      return outcome.result;
    } finally { await client.query("RESET ROLE"); }
  };
  const audits = async () => (await client.query("SELECT action,target_type,target_id::text,result,summary FROM audit_logs WHERE actor_user_id=$1 ORDER BY occurred_at", [userId])).rows;
  const sheet = async (doc) => (await client.query("SELECT s.data,s.revision,d.excerpt FROM document_sheets s JOIN documents d ON d.id=s.document_id WHERE s.document_id=$1", [doc])).rows[0];
  const version = async (doc) => (await client.query(`SELECT xmin::text || ':' || to_char(updated_at,'YYYY-MM-DD"T"HH24:MI:SS.US') || 'Z' AS v, excerpt FROM documents WHERE id=$1`, [doc])).rows[0];
  return { client, userId, subject, project, id, token, sheetDoc, pageDoc, call, audits, sheet, version };
}
const code = (name) => (error) => error instanceof BotWriteError && error.code === name;
const rows3 = (columns) => ["寄りのカット", "引きのカット", "手元のカット"].map((title, i) => ({ [columns[0].id]: title, [columns[1].id]: "未着手", [columns[2].id]: `角度${i}` }));

test("append_sheet_rows: three rows persist with excerpt, one audit and replay without growth", { skip: !READY }, async (t) => {
  const f = await fixture(t);
  const { doc, columns } = await f.sheetDoc();
  const input = { request_id: crypto.randomUUID(), document_id: doc, expected_revision: 0, rows: rows3(columns) };
  const result = await f.call("append_sheet_rows", input);
  assert.deepEqual(result, { document_id: doc, revision: 1, appended_rows: 3, href: `/documents/${doc}` });
  const saved = await f.sheet(doc);
  assert.equal(saved.revision, 1);
  assert.deepEqual(saved.data.rows.map((r) => r.cells[columns[0].id]), ["寄りのカット", "引きのカット", "手元のカット"]);
  assert.match(saved.excerpt, /引きのカット/);
  assert.deepEqual(await f.call("append_sheet_rows", input), result);
  assert.equal((await f.sheet(doc)).data.rows.length, 3);
  await assert.rejects(f.call("append_sheet_rows", { ...input, rows: rows3(columns).slice(0, 1) }), code("request_id_conflict"));
  const log = await f.audits();
  assert.equal(log.length, 1);
  assert.deepEqual(log[0], { action: "bot.sheet_rows_appended", target_type: "document", target_id: doc, result: "success", summary: { connection_id: f.id, changed: true, row_count: 3 } });
  // Existing rows are kept in order; a second append adds after them.
  const next = await f.call("append_sheet_rows", { request_id: crypto.randomUUID(), document_id: doc, expected_revision: 1, rows: [{ [columns[0].id]: "追加" }] });
  assert.equal(next.revision, 2);
  assert.deepEqual((await f.sheet(doc)).data.rows.map((r) => r.cells[columns[0].id]), ["寄りのカット", "引きのカット", "手元のカット", "追加"]);
});

test("append_sheet_rows: stale revision, unknown columns, wrong types and the 200-row cap reject without changes", { skip: !READY }, async (t) => {
  const f = await fixture(t);
  const { doc, columns } = await f.sheetDoc();
  const before = await f.sheet(doc);
  const base = { document_id: doc, expected_revision: 0 };
  await assert.rejects(f.call("append_sheet_rows", { ...base, request_id: crypto.randomUUID(), expected_revision: 3, rows: rows3(columns) }), code("version_conflict"));
  await assert.rejects(f.call("append_sheet_rows", { ...base, request_id: crypto.randomUUID(), rows: [{ [crypto.randomUUID()]: "x", [columns[0].id]: "t" }] }), code("invalid_rows"));
  await assert.rejects(f.call("append_sheet_rows", { ...base, request_id: crypto.randomUUID(), rows: [{ [columns[0].id]: "t", [columns[1].id]: "存在しない選択肢" }] }), code("invalid_rows"));
  await assert.rejects(f.call("append_sheet_rows", { ...base, request_id: crypto.randomUUID(), rows: [{ [columns[0].id]: 42 }] }), code("invalid_rows"));
  await assert.rejects(f.call("append_sheet_rows", { ...base, request_id: crypto.randomUUID(), rows: Array.from({ length: 21 }, () => ({ [columns[0].id]: "t" })) }), (e) => e.name === "ZodError");
  // Fill to 195 rows, then 6 more must be refused instead of trimmed.
  const full = { ...before.data, rows: Array.from({ length: 195 }, (_, i) => ({ id: crypto.randomUUID(), cells: { [columns[0].id]: `既存${i}` } })) };
  await f.client.query(`UPDATE document_sheets SET data=$1::jsonb,revision=revision+1 WHERE document_id=$2`, [JSON.stringify(full), doc]);
  const filled = await f.sheet(doc);
  await assert.rejects(f.call("append_sheet_rows", { ...base, request_id: crypto.randomUUID(), expected_revision: filled.revision, rows: Array.from({ length: 6 }, () => ({ [columns[0].id]: "溢れ" })) }), code("invalid_rows"));
  const after = await f.sheet(doc);
  assert.equal(after.revision, filled.revision);
  assert.equal(after.data.rows.length, 195);
  assert.deepEqual(await f.audits(), []);
});

test("append_document_section: appends a heading after the untouched body; published, sheet and stale versions reject", { skip: !READY }, async (t) => {
  const f = await fixture(t);
  const doc = await f.pageDoc();
  const before = await f.version(doc);
  const input = { request_id: crypto.randomUUID(), document_id: doc, expected_version: before.v, heading: "台本", body: "1. つかみ\n2. 本題" };
  const result = await f.call("append_document_section", input);
  const after = await f.version(doc);
  assert.equal(after.excerpt, "既存の本文\n二行目\n\n## 台本\n\n1. つかみ\n2. 本題");
  assert.ok(after.excerpt.startsWith(before.excerpt));
  assert.deepEqual(result, { document_id: doc, version: after.v, appended_bytes: Buffer.byteLength("\n\n## 台本\n\n1. つかみ\n2. 本題"), href: `/documents/${doc}` });
  assert.deepEqual(await f.call("append_document_section", input), result);
  assert.equal((await f.version(doc)).excerpt, after.excerpt);
  const history = await readDocumentRevisions(f.client, f.userId, doc);
  assert.deepEqual(history.revisions.map(row => [row.source, row.excerpt_preview]), [["bot", before.excerpt]]);
  await assert.rejects(f.call("append_document_section", { ...input, request_id: crypto.randomUUID() }), code("version_conflict"));
  const published = await f.pageDoc(f.userId, "公開済み", "published");
  await assert.rejects(f.call("append_document_section", { ...input, request_id: crypto.randomUUID(), document_id: published, expected_version: (await f.version(published)).v }), code("status_not_allowed"));
  const { doc: sheetDoc } = await f.sheetDoc();
  await assert.rejects(f.call("append_document_section", { ...input, request_id: crypto.randomUUID(), document_id: sheetDoc, expected_version: (await f.version(sheetDoc)).v }), code("status_not_allowed"));
  await assert.rejects(f.call("append_sheet_rows", { request_id: crypto.randomUUID(), document_id: doc, expected_revision: 0, rows: [{ a: "b" }] }), code("status_not_allowed"));
  const large = await f.pageDoc(f.userId, "x".repeat(65536 - 10));
  await assert.rejects(f.call("append_document_section", { ...input, request_id: crypto.randomUUID(), document_id: large, expected_version: (await f.version(large)).v }), code("document_too_large"));
  assert.equal((await f.version(large)).excerpt.length, 65526);
  await assert.rejects(f.call("append_document_section", { ...input, request_id: crypto.randomUUID(), heading: "改行\n見出し" }), (e) => e.name === "ZodError");
  await assert.rejects(f.call("append_document_section", { ...input, request_id: crypto.randomUUID(), body: "あ".repeat(6000) }), (e) => e.name === "ZodError");
  const log = await f.audits();
  assert.deepEqual(log.map((r) => [r.action, r.result, r.summary.appended_bytes]), [["bot.document_appended", "success", result.appended_bytes]]);
});

test("append tools: another account's or a missing Document is target_unavailable with exactly one denied audit", { skip: !READY }, async (t) => {
  const f = await fixture(t);
  const other = await seedUser(f.client, "append_other");
  const foreignSheet = await f.sheetDoc(other, null);
  const foreignPage = await f.pageDoc(other, "他人の本文");
  const foreignBefore = await f.version(foreignPage);
  await assert.rejects(f.call("append_sheet_rows", { request_id: crypto.randomUUID(), document_id: foreignSheet.doc, expected_revision: 0, rows: rows3(foreignSheet.columns) }), code("target_unavailable"));
  assert.equal((await f.sheet(foreignSheet.doc)).data.rows.length, 0);
  let log = await f.audits();
  assert.equal(log.length, 1);
  assert.deepEqual(log[0], { action: "bot.sheet_rows_appended", target_type: "document", target_id: foreignSheet.doc, result: "denied", summary: { connection_id: f.id, changed: false, reason: "target_unavailable" } });
  await assert.rejects(f.call("append_document_section", { request_id: crypto.randomUUID(), document_id: foreignPage, expected_version: foreignBefore.v, heading: "h", body: "b" }), code("target_unavailable"));
  assert.equal((await f.version(foreignPage)).excerpt, "他人の本文");
  await assert.rejects(f.call("append_document_section", { request_id: crypto.randomUUID(), document_id: "922337203685477000", expected_version: foreignBefore.v, heading: "h", body: "b" }), code("target_unavailable"));
  log = await f.audits();
  assert.deepEqual(log.map((r) => [r.action, r.result]), [["bot.sheet_rows_appended", "denied"], ["bot.document_appended", "denied"], ["bot.document_appended", "denied"]]);
});

test("append tools: bot_request_id is validated (owner, this connection, pending) and never completed", { skip: !READY }, async (t) => {
  const f = await fixture(t);
  const doc = await f.pageDoc();
  const request = crypto.randomUUID();
  await f.client.query(`INSERT INTO bot_requests(id,user_id,supabase_subject,connection_id,client_operation_id,fingerprint,source_kind,source_document_id,project_id,source_version,operation,instruction,write_request_id)
    VALUES($1,$2,$3,$4,gen_random_uuid(),repeat('a',64),'document',$5,$6,'v1','create_document_draft','台本を足して',gen_random_uuid())`, [request, f.userId, f.subject, f.id, doc, f.project]);
  const base = { document_id: doc, heading: "h", body: "b" };
  await f.call("append_document_section", { ...base, request_id: crypto.randomUUID(), expected_version: (await f.version(doc)).v, bot_request_id: request });
  assert.equal((await f.client.query("SELECT state FROM bot_requests WHERE id=$1", [request])).rows[0].state, "pending");
  await assert.rejects(f.call("append_document_section", { ...base, request_id: crypto.randomUUID(), expected_version: (await f.version(doc)).v, bot_request_id: crypto.randomUUID() }), code("request_unavailable"));
  await f.client.query("UPDATE bot_requests SET state='cancelled',cancelled_at=clock_timestamp() WHERE id=$1", [request]).catch(async () => {
    await f.client.query("UPDATE bot_requests SET expires_at=clock_timestamp()-interval '1 second', created_at=clock_timestamp()-interval '1 day' WHERE id=$1", [request]);
  });
  await assert.rejects(f.call("append_document_section", { ...base, request_id: crypto.randomUUID(), expected_version: (await f.version(doc)).v, bot_request_id: request }), (e) => e instanceof BotWriteError && ["request_unavailable", "request_expired"].includes(e.code));
});

test("append tools: no scope, revoked grants and RLS stop Bot sheet writes even through direct SQL", { skip: !READY }, async (t) => {
  const f = await fixture(t, ["tasks:read", "documents:draft:create"]);
  const { doc, columns } = await f.sheetDoc();
  await assert.rejects(f.call("append_sheet_rows", { request_id: crypto.randomUUID(), document_id: doc, expected_revision: 0, rows: rows3(columns) }), (e) => e.message === "Unauthorized");
  // Even with the Worker check bypassed, the restrictive policy hides the sheet from a Bot actor without documents:append.
  await f.client.query("SET ROLE renote_prod_workers_writer");
  try {
    await useBotConnection(f.client, f.token, ["tasks:read"], async (actor, c) => {
      await assert.rejects(runBotAppend(c, actor, "append_sheet_rows", { request_id: crypto.randomUUID(), document_id: doc, expected_revision: 0, rows: rows3(columns) },
        crypto.randomUUID(), new AbortController().signal), (e) => e.message === "Unauthorized");
      await c.query("SELECT set_config('renote.sheet_user_id',$1,true)", [actor.userId]);
      assert.equal((await c.query("SELECT count(*)::int n FROM document_sheets WHERE document_id=$1", [doc])).rows[0].n, 0);
      assert.equal((await c.query("UPDATE document_sheets SET revision=revision+1 WHERE document_id=$1", [doc])).rowCount, 0);
    });
  } finally { await f.client.query("RESET ROLE"); }
  // The same grant upgraded by a re-consent can append; revocation then stops it again.
  const g = await fixture(t);
  const sheet = await g.sheetDoc();
  await g.call("append_sheet_rows", { request_id: crypto.randomUUID(), document_id: sheet.doc, expected_revision: 0, rows: rows3(sheet.columns) });
  await g.client.query("UPDATE bot_connections SET revoked_at=clock_timestamp() WHERE id=$1", [g.id]);
  await assert.rejects(g.call("append_sheet_rows", { request_id: crypto.randomUUID(), document_id: sheet.doc, expected_revision: 1, rows: rows3(sheet.columns) }), (e) => e.message === "Unauthorized");
  assert.equal((await g.sheet(sheet.doc)).revision, 1);
});

function rpc(method, params) {
  const version = "2026-07-28";
  return new Request("https://worker.example/mcp", {
    method: "POST",
    headers: { authorization: "Bearer fixture", "content-type": "application/json", accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": version, "Mcp-Method": method, ...(params?.name ? { "Mcp-Name": params.name } : {}) },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: { ...params, _meta: {
      "io.modelcontextprotocol/protocolVersion": version,
      "io.modelcontextprotocol/clientInfo": { name: "append", version: "1" },
      "io.modelcontextprotocol/clientCapabilities": {} } } }),
  });
}
const allow = { async limit() { return { success: true }; } };
const envFor = (f, flags = {}) => ({ MCP_ENABLED: "true", MCP_READ_ENABLED: "true", MCP_WRITE_ENABLED: "true", MCP_AUDIT_POLICY_APPROVED: "true",
  MCP_DOCUMENT_READ_ENABLED: "true", MCP_DOCUMENT_APPEND_ENABLED: "true", MCP_CURSOR_SECRET: crypto.randomUUID() + crypto.randomUUID(),
  MCP_PUBLIC_ORIGIN: "https://worker.example", BOT_OAUTH_ISSUER: "https://auth.example", FRONTEND_URLS: "https://app.example",
  BOT_AUTH: { async verifyAccessToken() { return f.token; } }, MCP_RATE_IP: allow, MCP_RATE_READ: allow, MCP_RATE_WRITE: allow, ...flags });

async function mcp(f, method, params, flags = {}) {
  return handleBotMcp(rpc(method, params), envFor(f, flags), async (_env, token, scopes, callback) => {
    await f.client.query("SET ROLE renote_prod_workers_writer");
    try { return await useBotConnection(f.client, token, scopes, callback); }
    finally { await f.client.query("RESET ROLE"); }
  });
}
async function getDocument(f, doc, flags = {}) {
  const response = await mcp(f, "tools/call", { name: "get_document", arguments: { id: doc } }, flags);
  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(payload.result.isError, undefined, JSON.stringify(payload));
  return JSON.parse(payload.result.content[0].text);
}

test("get_document: flag ON without append scope and page Documents expose no sheet", { skip: !READY }, async (t) => {
  const f = await fixture(t, ALL.filter(scope => scope !== "documents:append"));
  const { doc } = await f.sheetDoc();
  const result = await getDocument(f, doc);
  assert.equal(result.body, "");
  assert.equal(Object.hasOwn(result, "sheet"), false);
  assert.equal(Object.hasOwn(result, "body_omitted"), false);
  await f.client.query("UPDATE documents SET excerpt=$2 WHERE id=$1", [doc, "x".repeat(65537)]);
  const denied = await (await mcp(f, "tools/call", { name: "get_document", arguments: { id: doc } })).json();
  assert.equal(denied.result.isError, true);
  assert.equal(denied.result.content[0].text, "document_too_large");
  const g = await fixture(t);
  const page = await g.pageDoc();
  const shown = await getDocument(g, page);
  assert.equal(shown.body, "既存の本文\n二行目");
  assert.equal(Object.hasOwn(shown, "sheet"), false);
  const large = await g.pageDoc(g.userId, "x".repeat(65537));
  const failed = await (await mcp(g, "tools/call", { name: "get_document", arguments: { id: large } })).json();
  assert.equal(failed.result.isError, true);
  assert.equal(failed.result.content[0].text, "document_too_large");
});

test("get_document: large sheets return shape without a partial body and can be appended", { skip: !READY }, async (t) => {
  const f = await fixture(t);
  const { doc, columns } = await f.sheetDoc();
  const current = await f.sheet(doc);
  const data = parseSheetData({ ...current.data, rows: Array.from({ length: 20 }, (_, i) => ({
    id: crypto.randomUUID(), cells: { [columns[0].id]: `既存${i}`, [columns[2].id]: "あ".repeat(2000) },
  })) });
  const excerpt = sheetMarkdown(data);
  assert.ok(Buffer.byteLength(excerpt) > 65536);
  await f.client.query("UPDATE document_sheets SET data=$2::jsonb,revision=revision+1 WHERE document_id=$1", [doc, JSON.stringify(data)]);
  await f.client.query("UPDATE documents SET excerpt=$2 WHERE id=$1", [doc, excerpt]);
  const shown = await getDocument(f, doc);
  assert.equal(shown.body_omitted, true);
  assert.equal(Object.hasOwn(shown, "body"), false);
  assert.equal(shown.body_bytes, Buffer.byteLength(excerpt));
  assert.deepEqual(shown.sheet, { revision: 1, row_count: 20, columns: data.columns });
  assert.equal(JSON.stringify(shown).includes("あ".repeat(2000)), false);
  const stopped = await (await mcp(f, "tools/call", { name: "get_document", arguments: { id: doc } }, { MCP_DOCUMENT_APPEND_ENABLED: "false" })).json();
  assert.equal(stopped.result.content[0].text, "document_too_large");
  const reply = await f.call("append_sheet_rows", { document_id: doc, request_id: crypto.randomUUID(), expected_revision: shown.sheet.revision,
    rows: [{ [shown.sheet.columns[0].id]: "追記" }] });
  assert.equal(reply.revision, 2);
  assert.equal((await f.sheet(doc)).data.rows.length, 21);
  assert.deepEqual((await f.sheet(doc)).data.rows.slice(0, 20), data.rows);
  const listed = (await (await mcp(f, "tools/list", {})).json()).result.tools.find(tool => tool.name === "get_document");
  for (const term of ["sheet", "revision", "row_count", "columns", "documents:append", "body_omitted"]) assert.ok(listed.description.includes(term), term);
});

test("get_document: JSON expansion keeps a bounded sheet shape and explicitly omits the body", { skip: !READY }, async (t) => {
  const f = await fixture(t);
  const { doc } = await f.sheetDoc();
  const current = await f.sheet(doc);
  const data = parseSheetData({ ...current.data, columns: [current.data.columns[0], ...Array.from({ length: 19 }, (_, i) => ({
    id: crypto.randomUUID(), name: `選択${i}`, type: "select",
    options: Array.from({ length: 30 }, (_, j) => "\u0001".repeat(58) + String(j).padStart(2, "0")),
  }))] });
  await f.client.query("UPDATE document_sheets SET data=$2::jsonb,revision=revision+1 WHERE document_id=$1", [doc, JSON.stringify(data)]);
  await f.client.query("UPDATE documents SET excerpt=$2 WHERE id=$1", [doc, "\u0001".repeat(65536)]);
  const shown = await getDocument(f, doc);
  assert.equal(shown.body_omitted, true);
  assert.equal(Object.hasOwn(shown, "body"), false);
  assert.equal(shown.body_bytes, 65536);
  assert.equal(shown.sheet.revision, 1);
  assert.deepEqual(shown.sheet.columns, data.columns);
});

test("get_document: sheet shape never bypasses Document or Project ownership", { skip: !READY }, async (t) => {
  const f = await fixture(t);
  const foreign = await seedUser(f.client, "append_other");
  const project = await seedProject(f.client, foreign, "foreign");
  const theirs = await f.sheetDoc(foreign, project);
  const wrongProject = await f.sheetDoc(f.userId, project);
  for (const id of [theirs.doc, wrongProject.doc, "9223372036854775807"]) {
    const response = await (await mcp(f, "tools/call", { name: "get_document", arguments: { id } })).json();
    assert.equal(response.result.isError, true);
    assert.equal(response.result.content[0].text, "target_unavailable");
  }
});

test("get_document: malformed saved sheet metadata preserves the previously readable excerpt", { skip: !READY }, async (t) => {
  const f = await fixture(t);
  const { doc } = await f.sheetDoc();
  const malformed = { version: 1, columns: [{ id: "broken", name: "broken", type: "text", role: "title" }], rows: [] };
  await f.client.query("UPDATE document_sheets SET data=$2::jsonb,revision=revision+1 WHERE document_id=$1", [doc, JSON.stringify(malformed)]);
  await f.client.query("UPDATE documents SET excerpt='読める本文' WHERE id=$1", [doc]);
  const shown = await getDocument(f, doc);
  assert.equal(shown.body, "読める本文");
  assert.equal(Object.hasOwn(shown, "sheet"), false);
});

test("published sheets are also forbidden by the installed database constraint", { skip: !READY }, async (t) => {
  const f = await fixture(t);
  const { doc } = await f.sheetDoc();
  const before = await f.sheet(doc);
  await assert.rejects(f.client.query("UPDATE documents SET publication_status='published' WHERE id=$1", [doc]),
    error => error.code === "23514" && error.constraint === "documents_content_format_check");
  assert.deepEqual(await f.sheet(doc), before);
});

test("append tools over MCP: listed only with the flag exactly \"true\" and the scope; write stop and flag OFF return 503", { skip: !READY }, async (t) => {
  const f = await fixture(t);
  const run = async (_env, token, scopes, callback) => {
    await f.client.query("SET ROLE renote_prod_workers_writer");
    try { return await useBotConnection(f.client, token, scopes, callback); } finally { await f.client.query("RESET ROLE"); }
  };
  const names = async (env) => (await (await handleBotMcp(rpc("tools/list", {}), env, run)).json()).result.tools.map((tool) => tool.name);
  assert.ok((await names(envFor(f))).includes("append_sheet_rows"));
  assert.ok((await names(envFor(f))).includes("append_document_section"));
  for (const flags of [{ MCP_DOCUMENT_APPEND_ENABLED: "TRUE" }, { MCP_DOCUMENT_APPEND_ENABLED: undefined }, { MCP_WRITE_ENABLED: "false", MCP_AUDIT_POLICY_APPROVED: "false" }]) {
    const listed = await names(envFor(f, flags));
    assert.ok(!listed.includes("append_sheet_rows") && !listed.includes("append_document_section"), JSON.stringify(flags));
  }
  const { doc, columns } = await f.sheetDoc();
  // get_document exposes column IDs and the revision only to an append-enabled grant.
  const read = await handleBotMcp(rpc("tools/call", { name: "get_document", arguments: { id: doc } }), envFor(f), run);
  const shown = JSON.parse((await read.json()).result.content[0].text);
  assert.equal(shown.sheet.revision, 0);
  assert.deepEqual(shown.sheet.columns.map((c) => c.id), columns.map((c) => c.id));
  const hidden = await handleBotMcp(rpc("tools/call", { name: "get_document", arguments: { id: doc } }), envFor(f, { MCP_DOCUMENT_APPEND_ENABLED: "false" }), run);
  assert.equal(JSON.parse((await hidden.json()).result.content[0].text).sheet, undefined);
  const args = { request_id: crypto.randomUUID(), document_id: doc, expected_revision: 0, rows: rows3(columns) };
  for (const flags of [{ MCP_DOCUMENT_APPEND_ENABLED: "false" }, { MCP_WRITE_ENABLED: "false", MCP_AUDIT_POLICY_APPROVED: "false" }, { MCP_ENABLED: "false" }]) {
    const response = await handleBotMcp(rpc("tools/call", { name: "append_sheet_rows", arguments: args }), envFor(f, flags), run);
    assert.equal(response.status, 503, JSON.stringify(flags));
  }
  assert.equal((await f.sheet(doc)).revision, 0);
  const response = await handleBotMcp(rpc("tools/call", { name: "append_sheet_rows", arguments: args }), envFor(f), run);
  const body = await response.json();
  assert.equal(body.result.isError, undefined, JSON.stringify(body));
  assert.equal(JSON.parse(body.result.content[0].text).appended_rows, 3);
  assert.equal((await f.audits()).length, 1);
});

test("document revisions enforce owner scope, conflicts and reversible restoration", { skip: !READY }, async t => {
  const { client: c, userId: owner, pageDoc } = await fixture(t);
  const id = await pageDoc(owner, "前".repeat(200));
  const other = await seedUser(c, "reader");
  const second = await pageDoc();
  const list = async () => (await readDocumentRevisions(c, owner, id)).revisions;
  await updateDocument(c, owner, id, { tags: ["例"] });
  await updateDocument(c, owner, id, { excerpt: "前".repeat(200) });
  assert.deepEqual(await list(), []);
  await updateDocument(c, owner, id, { title: "Next" });
  await updateDocument(c, owner, id, { excerpt: "New" });
  const [first] = await list();
  assert.equal((await list()).length, 1);
  assert.equal(first.source, "manual");
  assert.equal(first.excerpt_preview.length, 100);
  assert.ok(!("excerpt" in first));
  const { current, revision } = await readDocumentRevisions(c, owner, id, first.id);
  assert.equal(current.title, "Next");
  assert.equal(current.excerpt, "New");
  assert.equal(revision.title, "Doc");
  assert.equal(revision.excerpt, "前".repeat(200));
  await assert.rejects(readDocumentRevisions(c, other, id), DocumentNotFoundError);
  for (const [user, doc, rev] of [[other,id,first.id], [owner,second,first.id], [owner,id,"0"]]) {
    await assert.rejects(readDocumentRevisions(c, user, doc, rev), DocumentNotFoundError);
    await assert.rejects(restoreDocumentRevision(c, user, doc, rev, current.updated_at), DocumentNotFoundError);
  }
  await assert.rejects(restoreDocumentRevision(c, owner, id, first.id, "2020-01-01T00:00:00Z"), DocumentConflictError);
  assert.equal((await list()).length, 1);
  const { document } = await restoreDocumentRevision(c, owner, id, first.id, current.updated_at);
  assert.equal(document.body, revision.excerpt);
  assert.notEqual(document.updated_at, current.updated_at);
  const [undo] = await list();
  assert.equal(undo.source, "restore");
  const restored = await restoreDocumentRevision(c, owner, id, undo.id, document.updated_at);
  assert.equal(restored.document.body, current.excerpt);
  assert.equal(restored.document.title, current.title);
  await c.query("DELETE FROM documents WHERE id=$1", [id]);
  assert.equal((await c.query("SELECT 1 FROM document_revisions WHERE document_id=$1", [id])).rowCount, 0);
});

test("protected pages purge all revisions, and sheets and unlocked edits never create them", { skip: !READY }, async t => {
  const { client: c, userId: owner, pageDoc, sheetDoc } = await fixture(t);
  const id = await pageDoc();
  const { doc: sheet } = await sheetDoc();
  const access = { secret: crypto.randomUUID(), session: { kind: "browser", authentication: {
    aal: "aal2", methods: [{ method: "totp", timestamp: Math.floor(Date.now()/1000) }],
  } } };
  await updateDocument(c, owner, id, { excerpt: "Updated" });
  const [rev] = (await readDocumentRevisions(c, owner, id)).revisions;
  await changeProtection(c, owner, "document", id, { enabled: true }, access);
  await updateDocument(c, owner, id, { excerpt: "Changed" }, access);
  await updateDocument(c, owner, sheet, { title: "New sheet" });
  assert.deepEqual(await readDocumentRevisions(c, owner, sheet), { revisions: [], supported: false });
  await assert.rejects(readDocumentRevisions(c, owner, id), { status: 409 });
  for (const doc of [id, sheet]) {
    await assert.rejects(readDocumentRevisions(c, owner, doc, rev.id), { status: 409 });
    await assert.rejects(restoreDocumentRevision(c, owner, doc, rev.id, "2025-01-01T00:00:00Z"), { status: 409 });
    await c.query("SELECT set_config('renote.revision_user_id',$1,false)", [owner]);
    await assert.rejects(c.query("INSERT INTO document_revisions(document_id,user_id,title,excerpt,source) VALUES($1,$2,'x','y','manual')", [doc,owner]), { code: "42501" });
  }
  await c.query("RESET renote.revision_user_id");
  await changeProtection(c, owner, "document", id, { enabled: false }, access);
  assert.deepEqual((await readDocumentRevisions(c, owner, id)).revisions, []);
  assert.equal((await c.query("SELECT 1 FROM document_revisions WHERE document_id=$1", [sheet])).rowCount, 0);
});

test("revision grants, bot isolation, duplicate suppression and retention hold in PostgreSQL", { skip: !READY }, async t => {
  const { client: c, userId: owner, pageDoc } = await fixture(t);
  await c.query(file("verify-document-revisions-production.sql"));
  const id = await pageDoc();
  const other = await seedUser(c, "other");
  const insert = (title, source) => c.query(`INSERT INTO document_revisions(document_id,user_id,title,excerpt,source)
    VALUES($1,$2,$3,'body',$4)`, [id,owner,title,source]);
  const count = async () => (await c.query("SELECT 1 FROM document_revisions WHERE document_id=$1", [id])).rowCount;
  for (const r of ["anon","authenticated","service_role"]) {
    await c.query("SET ROLE " + r);
    await assert.rejects(count(), {code:"42501"});
    await c.query("RESET ROLE");
  }
  await c.query("BEGIN");
  try {
    await c.query("SET LOCAL ROLE renote_workers_writer");
    await c.query("SELECT set_config('renote.revision_user_id',$1,true)", [owner]);
    await insert("first","manual");
    await insert("second","manual");
    await insert("first","sync");
    assert.equal(await count(), 1);
    await c.query("RESET ROLE");
    await c.query("UPDATE document_revisions SET created_at=now()-interval '11 minutes' WHERE document_id=$1", [id]);
    await c.query("SET LOCAL ROLE renote_workers_writer");
    await insert("second","manual");
    assert.equal(await count(), 2);
    for (let i=0; i<51; i++) await insert(String(i),"sync");
    assert.equal(await count(), 50);
    const oldest = await c.query("SELECT title FROM document_revisions WHERE document_id=$1 ORDER BY created_at,id LIMIT 1", [id]);
    assert.equal(oldest.rows[0].title, "1");
    await c.query("SET LOCAL renote.bot_request_actor='bot'");
    assert.equal(await count(), 0);
    await c.query("SET LOCAL renote.bot_request_actor='browser'");
    await c.query("SET LOCAL ROLE renote_prod_workers_reader");
    assert.equal(await count(), 50);
    await c.query("SELECT set_config('renote.revision_user_id',$1,true)", [other]);
    assert.equal(await count(), 0);
  } finally { await c.query("ROLLBACK"); }
  for (const r of ["renote_workers_writer","renote_prod_workers_writer"]) {
    await c.query("SET ROLE " + r);
    await assert.rejects(c.query("DELETE FROM document_revisions WHERE false"), {code:"42501"});
    await assert.rejects(c.query("UPDATE document_revisions SET title='x' WHERE false"), {code:"42501"});
    await assert.rejects(insert("missing owner","manual"), {code:"42501"});
    await c.query("RESET ROLE");
  }
});

test("Notion saves the previous title and body once, and revision failures roll back content edits", { skip: !READY }, async t => {
  const { client: c, userId: owner, pageDoc } = await fixture(t);
  const id = await pageDoc(owner, "Original");
  const pageId = crypto.randomUUID();
  const secret = crypto.randomUUID();
  const cipher = await encryptIntegrationToken("example", secret);
  await c.query(`INSERT INTO notion_connections(user_id,access_token_ciphertext,database_id,sync_enabled,created_at,updated_at)
    VALUES ($1,$2,'db',true,now(),now())`, [owner,cipher]);
  await c.query(`UPDATE documents SET external_source='notion', external_id=$2, updated_at='2024-01-01' WHERE id=$1`, [id,pageId]);
  const sync = async body => syncNotion(c, owner, { SECRET_KEY_BASE: secret }, {
    now: new Date("2024-02-01T00:00:00Z"),
    fetcher: async url => {
      const path = new URL(url).pathname;
      if (path === "/v1/databases/db") return Response.json({id:"db"});
      if (path.endsWith("/query")) return Response.json({results:[{id:pageId,last_edited_time:"2024-03-01T00:00:00Z",properties:{}}]});
      return Response.json({results:[{type:"paragraph",paragraph:{rich_text:[{plain_text:body}]}}]});
    },
  });
  await sync("Synced");
  await sync("Synced");
  const { revisions } = await readDocumentRevisions(c, owner, id);
  assert.deepEqual(revisions.map(r => [r.source,r.title,r.excerpt_preview]), [["sync","Doc","Original"]]);
  // Force a real SQL failure just before the snapshot is inserted.
  await c.query(`ALTER TABLE document_revisions ADD CONSTRAINT revision_test_failure
    CHECK (document_id <> ${BigInt(id)}) NOT VALID`);
  try {
    await assert.rejects(sync("Lost"), {code:"23514"});
    await assert.rejects(updateDocument(c, owner, id, { excerpt: "Lost" }), {code:"23514"});
    assert.equal((await c.query("SELECT excerpt FROM documents WHERE id=$1",[id])).rows[0].excerpt,"Synced");
  } finally {
    await c.query("ALTER TABLE document_revisions DROP CONSTRAINT revision_test_failure");
  }
});
