import assert from "node:assert/strict";
import test from "node:test";
import { decodeCursor, OwnedProjectNotFoundError, PostgresProjectReader } from "../src/projects.ts";
import { sanitizeSqlLike } from "../src/documents.ts";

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

function documentRow(overrides = {}) {
  return {
    id: 20,
    title: "Document",
    document_type: "draft",
    document_kind: "knowledge",
    post_format: "article",
    excerpt: "excerpt",
    slide_url: null,
    generated_at: new Date("2026-09-10T00:00:00Z"),
    publication_status: "draft",
    published_at: null,
    slug: null,
    tags: ["lp"],
    external_source: "notion",
    external_id: "ext-1",
    cursor_generated_at: "2026-09-10T00:00:00.123456Z",
    joined_project_id: 1,
    joined_project_name: "Launch Project",
    joined_task_id: 10,
    joined_task_title: "LP構成リサーチ",
    joined_task_status: "approved",
    joined_task_delegation_type: "other",
    joined_task_approved_at: new Date("2026-09-10T02:00:00Z"),
    ...overrides,
  };
}

test("document list binds owner visibility and does not use memberships", async () => {
  const client = clientWith([[documentRow()]]);
  const payload = await new PostgresProjectReader(client, "7").listDocuments({
    q: "100% ワークフロー", type: "draft", documentKind: "knowledge", paginate: false,
  });

  assert.equal(client.calls.length, 1);
  assert.match(client.calls[0].text, /d\.user_id = \$1/);
  assert.doesNotMatch(client.calls[0].text, /project_memberships/);
  assert.deepEqual(client.calls[0].values.slice(0, 4), ["7", `%${sanitizeSqlLike("100% ワークフロー")}%`, "draft", "knowledge"]);
  assert.equal(payload.documents[0].id, "20");
  assert.deepEqual(payload.documents[0].project, { id: "1", name: "Launch Project" });
  assert.deepEqual(payload.documents[0].source_task, {
    id: "10", title: "LP構成リサーチ", status: "approved", delegation_type: "other",
    approved_at: "2026-09-10T02:00:00Z",
  });
  assert.equal(payload.next_cursor, null);
});

test("document list ignores invalid type and kind allowlist values", async () => {
  const client = clientWith([[]]);
  await new PostgresProjectReader(client, "7").listDocuments({
    type: "report", documentKind: "document", paginate: false,
  });

  assert.deepEqual(client.calls[0].values.slice(2, 4), [null, null]);
});

test("document list requires an owned project before filtering", async () => {
  const client = clientWith([[]]);
  await assert.rejects(
    () => new PostgresProjectReader(client, "7").listDocuments({ projectId: "99", paginate: true, limit: 50 }),
    (error) => {
      assert.ok(error instanceof OwnedProjectNotFoundError);
      assert.equal(error.message, "Couldn't find Project with 'id'=99");
      return true;
    },
  );
  assert.match(client.calls[0].text, /FROM projects/);
  assert.deepEqual(client.calls[0].values, ["99", "7"]);
  assert.equal(client.calls.length, 1);
});

test("document list paginates by generated_at and id with limit plus one", async () => {
  const client = clientWith([
    [{ id: 1 }],
    [documentRow({ id: 22, cursor_generated_at: "2026-09-10T00:00:00.123456Z" }), documentRow({ id: 21 })],
  ]);
  const payload = await new PostgresProjectReader(client, "7").listDocuments({
    projectId: "1", paginate: true, limit: 1,
  });

  assert.equal(client.calls[1].values.at(-3), 2);
  assert.match(client.calls[1].text, /generated_at DESC, d.id DESC/);
  assert.deepEqual(payload.documents.map((item) => item.id), ["22"]);
  assert.deepEqual(decodeCursor(payload.next_cursor), { timestamp: "2026-09-10T00:00:00.123456Z", id: "22" });
});

test("document list defaults to excluding closed documents and supports only/include", async () => {
  const client = clientWith([[]]);
  await new PostgresProjectReader(client, "7").listDocuments({ paginate: false });
  assert.equal(client.calls[0].values.at(-2), "exclude");
  assert.match(client.calls[0].text, /\$9::text = 'exclude' AND d\.closed_at IS NULL/);

  const onlyClient = clientWith([[documentRow({ closed_at: new Date("2026-09-20T00:00:00Z") })]]);
  const onlyPayload = await new PostgresProjectReader(onlyClient, "7").listDocuments({ closed: "only", paginate: false });
  assert.equal(onlyClient.calls[0].values.at(-2), "only");
  assert.equal(onlyPayload.documents[0].closed_at, "2026-09-20T00:00:00Z");

  const includeClient = clientWith([[]]);
  await new PostgresProjectReader(includeClient, "7").listDocuments({ closed: "include", paginate: false });
  assert.equal(includeClient.calls[0].values.at(-2), "include");
});

test("document list filters by ship_on and serializes the date", async () => {
  const client = clientWith([[documentRow({ ship_on: "2026-10-01" })]]);
  const payload = await new PostgresProjectReader(client, "7").listDocuments({ shipOn: "2026-10-01", paginate: false });

  assert.match(client.calls[0].text, /\$10::date IS NULL OR d\.ship_on = \$10::date/);
  assert.equal(client.calls[0].values.at(-1), "2026-10-01");
  assert.equal(payload.documents[0].ship_on, "2026-10-01");

  const todayClient = clientWith([[]]);
  await new PostgresProjectReader(todayClient, "7").listDocuments({ shipOn: "today", paginate: false });
  const expected = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit",
  }).format(new Date());
  assert.equal(todayClient.calls[0].values.at(-1), expected);

  const invalidClient = clientWith([[]]);
  await new PostgresProjectReader(invalidClient, "7").listDocuments({ shipOn: "not-a-date", paginate: false });
  assert.equal(invalidClient.calls[0].values.at(-1), null);
});

test("me lite uses username initials and does not emit profile fields", async () => {
  const client = clientWith([[{ avatar_url: "https://example.com/avatar.png", username: "renote" }]]);
  const payload = await new PostgresProjectReader(client, "7").getMeLite();

  assert.deepEqual(client.calls[0].values, ["7"]);
  assert.deepEqual(payload, { user: { avatar_url: "https://example.com/avatar.png", initials: "RE" } });
});

test("document show is owner-scoped and includes detail fields", async () => {
  const calls = [];
  const client = {
    calls,
    async query(text, values) {
      calls.push({ text, values });
      if (text.includes("FROM documents d")) {
        return { rows: [documentRow({ id: 20, excerpt: "body text", source_task_id: 10 })] };
      }
      return { rows: [] };
    },
  };
  const payload = await new PostgresProjectReader(client, "7").getDocument("20");

  assert.match(calls[0].text, /d\.user_id = \$1/);
  assert.deepEqual(calls[0].values, ["7", "20"]);
  assert.equal(payload.document.body, "body text");
});

test("document markdown is owner-scoped and includes knowledge frontmatter", async () => {
  const now = new Date("2026-09-12T12:00:00Z");
  const calls = [];
  const client = {
    calls,
    async query(text, values) {
      calls.push({ text, values });
      if (text.includes("FROM documents d")) {
        return {
          rows: [documentRow({
            id: 20, title: "AI導入判断メモ", document_type: "review", excerpt: "導入判断の論点を整理しました。",
            joined_project_name: "AI Knowledge", source_task_id: 10,
            joined_task_title: "AI導入調査",
          })],
        };
      }
      return { rows: [] };
    },
  };
  const payload = await new PostgresProjectReader(client, "7").getDocumentMarkdown("20", now);

  assert.match(calls[0].text, /d\.user_id = \$1/);
  assert.doesNotMatch(calls[0].text, /project_memberships/);
  assert.deepEqual(calls[0].values, ["7", "20"]);
  assert.equal(payload.filename, "document-20.md");
  assert.match(payload.markdown, /renote_type: "document"/);
  assert.match(payload.markdown, /title: "AI導入判断メモ"/);
  assert.match(payload.markdown, /project_name: "AI Knowledge"/);
  assert.match(payload.markdown, /source_task_title: "AI導入調査"/);
  assert.match(payload.markdown, /exported_at: "2026-09-12T12:00:00Z"/);
  assert.match(payload.markdown, /# AI導入判断メモ/);
  assert.doesNotMatch(payload.markdown, /AI lineage/);
});

test("document markdown uses the manual body fallback when the excerpt is empty", async () => {
  const now = new Date("2026-09-12T12:00:00Z");
  const viaTask = {
    async query(text) {
      if (text.includes("FROM documents d")) {
        return { rows: [documentRow({ id: 20, source_task_id: 10, excerpt: "" })] };
      }
      return { rows: [] };
    },
  };
  const taskOrigin = await new PostgresProjectReader(viaTask, "7").getDocumentMarkdown("20", now);
  assert.match(taskOrigin.markdown, /_本文はまだありません。_/);

  const manual = {
    async query(text) {
      if (text.includes("FROM documents d")) {
        return { rows: [documentRow({ id: 21, source_task_id: null, joined_task_id: null, joined_project_name: null, joined_task_title: null })] };
      }
      return { rows: [] };
    },
  };
  const payload = await new PostgresProjectReader(manual, "7").getDocumentMarkdown("21", now);
  assert.match(payload.markdown, /- Source task: none/);
  assert.match(payload.markdown, /- Project: none/);
});

test("existing Markdown export preserves Japanese headings, lists, code and quoted text in UTF-8",async()=>{
 const body='## 日本語の見出し\n\n- 資料📚\n- カンマ, と "引用"\n\n```ts\nconst 件数 = 2\n```\n\n[リンク](https://example.com/)';
 const client=clientWith([[documentRow({title:'取り込み用の資料',excerpt:body})]]);
 const exported=await new PostgresProjectReader(client,'7').getDocumentMarkdown('20');
 const decoded=new TextDecoder('utf-8',{fatal:true}).decode(new TextEncoder().encode(exported.markdown));
 assert.ok(decoded.includes(body));assert.match(decoded,/# 取り込み用の資料/);assert.equal(exported.filename,'document-20.md');
 assert.deepEqual(client.calls[0].values,['7','20']);assert.match(client.calls[0].text,/d\.user_id = \$1::bigint AND d\.id = \$2::bigint/);
});

test("document markdown 404s for a missing owned document", async () => {
  const { DocumentNotFoundError } = await import("../src/projects.ts");
  const client = clientWith([[]]);
  await assert.rejects(
    () => new PostgresProjectReader(client, "7").getDocumentMarkdown("99"),
    (error) => error instanceof DocumentNotFoundError,
  );
});

test("document show 404s for a missing owned document", async () => {
  const { DocumentNotFoundError } = await import("../src/projects.ts");
  const client = clientWith([[]]);
  await assert.rejects(
    () => new PostgresProjectReader(client, "7").getDocument("99"),
    (error) => {
      assert.ok(error instanceof DocumentNotFoundError);
      assert.equal(error.message, "Couldn't find Document with 'id'=99");
      return true;
    },
  );
});

test("me profile returns serialize_user fields without cockpit aggregates", async () => {
  const client = clientWith([[{
    id: 7, email: "ren@example.com", display_name: "Ren", bio: "bio", username: "renote",
    public_id: "abc12345", avatar_url: null, social_links: { x: "https://x.com/ren" },
    notifications_enabled: true, pilot_statement: "fly", created_at: new Date("2026-01-01T00:00:00Z"),
  }]]);
  const payload = await new PostgresProjectReader(client, "7").getMeProfile();

  assert.equal(payload.user.id, "7");
  assert.equal(payload.user.initials, "RE");
  assert.deepEqual(payload.user.social_links, { x: "https://x.com/ren", github: "", website: "" });
  assert.equal(payload.instruments, undefined);
  assert.equal(payload.heatmap, undefined);
});

test("me full defaults invalid range to 30d and includes cockpit keys", async () => {
  const client = {
    calls: [],
    async query(text, values) {
      this.calls.push({ text, values });
      if (text.includes("FROM users")) {
        return {
          rows: [{
            id: 7, email: "ren@example.com", display_name: "Ren", bio: "", username: "renote",
            public_id: "abc12345", avatar_url: null, social_links: {},
            notifications_enabled: true, pilot_statement: "", created_at: new Date("2026-01-01T00:00:00Z"),
          }],
        };
      }
      if (text.includes("UNION") || text.includes("GROUP BY 1")) return { rows: [] };
      if (text.includes("COUNT(*)") && text.includes("FROM tasks") && text.includes("approved")) {
        return { rows: [{ count: values.length === 1 ? 1 : 1 }] };
      }
      if (text.includes("COUNT(*)") && text.includes("FROM tasks") && !text.includes("approved")) {
        return { rows: [{ count: 2 }] };
      }
      if (text.includes("COUNT(*)") && text.includes("FROM memos")) {
        return { rows: [{ count: 3 }] };
      }
      if (text.includes("revision_count")) return { rows: [{ revision_count: 2 }] };
      if (text.includes("UNION")) return { rows: [] };
      if (text.includes("FROM channels c") && text.includes("pinned")) return { rows: [] };
      if (text.includes("FROM tasks t") && text.includes("LIMIT 20")) return { rows: [] };
      if (text.includes("FROM memos m") && text.includes("LIMIT 20")) return { rows: [] };
      if (text.includes("FROM memo_channels mc") && text.includes("ai_suggested")) return { rows: [] };
      if (text.includes("DATE(approved_at)") || text.includes("DATE(created_at)")) return { rows: [] };
      if (text.includes("FROM channels") && text.includes("ORDER BY position")) return { rows: [] };
      if (text.includes("mc.id IS NULL")) return { rows: [{ count: 0 }] };
      return { rows: [] };
    },
  };
  const payload = await new PostgresProjectReader(client, "7").getMeFull("week");

  assert.equal(payload.range, "30d");
  assert.equal(payload.user.id, "7");
  assert.equal(payload.instruments.judgments.value, 1);
  assert.equal(payload.instruments.delegated.value, 2);
  assert.equal(payload.instruments.memos_kept.value, 3);
  assert.equal(payload.streak, 0);
  assert.equal(payload.heatmap.length, 371);
  assert.deepEqual(payload.recent_flights, payload.timeline);
});

test("sanitizeSqlLike matches Rails percent and underscore escaping", () => {
  assert.equal(sanitizeSqlLike("100%_\\x"), "100\\%\\_\\\\x");
});

test("document link index is owner-scoped, returns no body, and only exposes obsidian paths", async () => {
  const calls = [];
  const client = {
    async query(text, values) {
      calls.push({ text, values });
      return { rows: [
        { id: 3, title: "会議", path: "仕事/会議.md", aliases: ["定例", 1] },
        { id: 2, title: "メモ", path: null, aliases: null },
      ] };
    },
  };
  const payload = await new PostgresProjectReader(client, "7").getDocumentLinkIndex();
  assert.match(calls[0].text, /WHERE d\.user_id = \$1::bigint/);
  assert.match(calls[0].text, /external_source = 'obsidian'/);
  assert.doesNotMatch(calls[0].text, /project_memberships|excerpt/);
  assert.deepEqual(calls[0].values, ["7", 2001]);
  assert.deepEqual(payload, {
    documents: [
      { id: "3", title: "会議", path: "仕事/会議.md", aliases: ["定例"] },
      { id: "2", title: "メモ", path: null, aliases: [] },
    ],
    truncated: false,
  });
});

test("document link index reports truncation past the limit", async () => {
  const rows = Array.from({ length: 2001 }, (_, i) => ({ id: i + 1, title: `t${i}`, path: null }));
  const client = { async query() { return { rows }; } };
  const payload = await new PostgresProjectReader(client, "7").getDocumentLinkIndex();
  assert.equal(payload.documents.length, 2000);
  assert.equal(payload.truncated, true);
});


test("documents missing the optional content format remain regular pages",async()=>{
 const client=clientWith([[documentRow()]]);
 const payload=await new PostgresProjectReader(client,"7").getDocument("20");
 assert.equal(payload.document.content_format,"page");
 assert.match(client.calls[0].text,/to_jsonb\(d\)->>'content_format'/);
});

test("document reads and Markdown only expose a task joined in the current project", async () => {
  const stale = documentRow({source_task_id: 10, joined_task_id: null, joined_task_title: null});
  const client = clientWith([[stale], [stale], [stale]]);
  const reader = new PostgresProjectReader(client, "7");
  assert.equal((await reader.listDocuments({paginate:false})).documents[0].source_task,null);
  assert.equal((await reader.getDocument("20")).document.source_task,null);
  const {markdown} = await reader.getDocumentMarkdown("20");
  assert.match(markdown,/source_task_id: null/);
  assert.match(markdown,/source_task_title: null/);
  for (const {text} of client.calls) {
    assert.match(text,/t\.project_id IS NOT DISTINCT FROM d\.project_id/);
    assert.match(text,/t\.id AS joined_task_id/);
  }
});
