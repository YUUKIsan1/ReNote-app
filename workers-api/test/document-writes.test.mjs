import assert from "node:assert/strict";
import test from "node:test";
import { createDocument, deleteDocument, DocumentNotFoundError, DocumentValidationError, OwnedProjectNotFoundError, publishDocument, updateDocument } from "../src/documents.ts";

function documentRow(overrides = {}) {
  return {
    id: 20, title: "調査メモ", document_type: "draft", document_kind: "knowledge",
    post_format: "article", excerpt: "要点", slide_url: null,
    generated_at: new Date("2026-09-12T00:00:00Z"), publication_status: "draft",
    published_at: null, slug: null, tags: ["調査", "wave-1"],
    external_source: null, external_id: null, source_task_id: null,
    joined_project_id: 3, joined_project_name: "移行", joined_task_id: null,
    joined_task_title: null, joined_task_status: null,
    joined_task_delegation_type: null, joined_task_approved_at: null,
    ...overrides,
  };
}

test("document creation normalizes Rails-compatible fields and returns the detail envelope atomically", async () => {
  const calls = [];
  const client = { calls, async query(text, values) {
    calls.push({ text, values });
    if (text.includes("SELECT id FROM projects")) return { rows: [{ id: "3" }] };
    if (text.includes("INSERT INTO documents")) return { rows: [{ id: "20" }] };
    if (text.includes("FROM documents d")) return { rows: [documentRow()] };
    return { rows: [] };
  } };

  const result = await createDocument(client, "7", {
    title: " 調査メモ ", excerpt: " 要点 ", document_type: "unknown",
    document_kind: "unknown", post_format: "unknown", project_id: "3",
    tags: [" #調査、WAVE-1 ", "調査", "invalid!"], slide_url: "   ",
  });

  assert.equal(result.document.title, "調査メモ");
  const insert = calls.find((call) => call.text.includes("INSERT INTO documents"));
  assert.deepEqual(insert.values.slice(0, 10), [
    "7", "調査メモ", "draft", "knowledge", "article", "要点", null, "3", ["調査", "wave-1"], "draft",
  ]);
  assert.equal(calls[0].text, "BEGIN");
  assert.equal(calls.at(-2).text, "COMMIT");
  assert.match(calls.at(-1).text.text, /INSERT INTO product_events/);
  assert.equal(calls.at(-1).text.values[2], "document_saved");
  assert.deepEqual(JSON.parse(calls.at(-1).text.values[5]), {
    project_id: "3", document_id: "20", save_kind: "content",
  });
});

test("document creation requires an owned project", async () => {
  const calls = [];
  const client = { calls, async query(text, values) { calls.push({ text, values }); return { rows: [] }; } };
  await assert.rejects(createDocument(client, "7", { title: "メモ", project_id: "9" }), OwnedProjectNotFoundError);
  assert.equal(calls.some((call) => call.text.includes("INSERT INTO documents")), false);
  assert.equal(calls.at(-1).text, "ROLLBACK");
});

test("document creation rejects a blank title before INSERT", async () => {
  const calls = [];
  const client = { calls, async query(text, values) { calls.push({ text, values }); return { rows: [] }; } };
  await assert.rejects(
    createDocument(client, "7", { title: "  " }),
    (error) => error instanceof DocumentValidationError && error.details.title[0] === "can't be blank",
  );
  assert.equal(calls.some((call) => call.text.includes("INSERT INTO documents")), false);
  assert.equal(calls.at(-1).text, "ROLLBACK");
});

test("document creation rejects a non-http slide URL before INSERT", async () => {
  const calls = [];
  const client = { calls, async query(text, values) { calls.push({ text, values }); return { rows: [] }; } };
  await assert.rejects(
    createDocument(client, "7", { title: "スライド", slide_url: "javascript:alert(1)" }),
    (error) => error instanceof DocumentValidationError && error.details.slide_url[0] === "はhttp(s)の公開URLを指定してください",
  );
  assert.equal(calls.some((call) => call.text.includes("INSERT INTO documents")), false);
  assert.equal(calls.at(-1).text, "ROLLBACK");
});

function updateClient(locked = {}) {
  const calls = [];
  return { calls, async query(text, values) {
    calls.push({ text, values });
    if (text.includes("FROM documents") && text.includes("FOR UPDATE")) return { rows: [{
      id: "20", title: "残すタイトル", document_type: "draft", document_kind: "knowledge",
      post_format: "article", excerpt: "古い本文", slide_url: "https://example.com/old",
      project_id: "3", tags: ["既存"], publication_status: "draft", closed_at: null, ...locked,
    }] };
    if (text.includes("SELECT id FROM projects")) return { rows: [{ id: "4" }] };
    if (text.includes("FROM documents d")) return { rows: [documentRow({ title: "残すタイトル", excerpt: "本文だけ更新" })] };
    return { rows: [] };
  } };
}

test("document update preserves omitted fields and updates only the requested content atomically", async () => {
  const client = updateClient();
  const result = await updateDocument(client, "7", "20", { excerpt: " 本文だけ更新 " });
  const update = client.calls.find((call) => call.text.includes("UPDATE documents"));
  assert.deepEqual(update.values, [
    "20", "残すタイトル", "draft", "knowledge", "article", "本文だけ更新",
    "https://example.com/old", "3", ["既存"], null, null,
  ]);
  assert.equal(result.document.excerpt, "本文だけ更新");
  assert.equal(client.calls[0].text, "BEGIN");
  assert.equal(client.calls.at(-2).text, "COMMIT");
  assert.match(client.calls.at(-1).text.text, /INSERT INTO product_events/);
  assert.equal(client.calls.at(-1).text.values[2], "document_saved");
  assert.equal(JSON.parse(client.calls.at(-1).text.values[5]).save_kind, "content");
});

test("document update marks shelf and schedule changes as metadata saves", async () => {
  const client = updateClient();
  await updateDocument(client, "7", "20", { ship_on: "2026-10-10", closed: true });
  assert.equal(client.calls.at(-2).text, "COMMIT");
  assert.equal(client.calls.at(-1).text.values[2], "document_saved");
  assert.equal(JSON.parse(client.calls.at(-1).text.values[5]).save_kind, "metadata");
});

test("document update emits nothing when no provided field changes the row", async () => {
  const client = updateClient();
  await updateDocument(client, "7", "20", {});
  assert.equal(client.calls.at(-1).text, "COMMIT");
  const reopened = updateClient();
  await updateDocument(reopened, "7", "20", { closed: false });
  assert.equal(reopened.calls.at(-1).text, "COMMIT");
});

test("document update changes to an owned project and ignores invalid enum replacements", async () => {
  const client = updateClient();
  await updateDocument(client, "7", "20", {
    project_id: "4", document_type: "invalid", document_kind: "invalid", post_format: "invalid",
    tags: [" #更新、WAVE-2 ", "更新"], slide_url: " ",
  });
  const update = client.calls.find((call) => call.text.includes("UPDATE documents"));
  assert.deepEqual(update.values.slice(2), ["draft", "knowledge", "article", "古い本文", null, "4", ["更新", "wave-2"], null, null]);
  assert.equal(client.calls.some((call) => call.text.includes("SELECT id FROM projects")), true);
});

test("document update sets and clears ship_on for 今日出す", async () => {
  const client = updateClient();
  await updateDocument(client, "7", "20", { ship_on: "2026-10-01" });
  const update = client.calls.find((call) => call.text.includes("UPDATE documents"));
  assert.equal(update.values.at(-1), "2026-10-01");

  const clearing = updateClient({ ship_on: "2026-10-01" });
  await updateDocument(clearing, "7", "20", { ship_on: null });
  const cleared = clearing.calls.find((call) => call.text.includes("UPDATE documents"));
  assert.equal(cleared.values.at(-1), null);

  const emptyString = updateClient({ ship_on: "2026-10-01" });
  await updateDocument(emptyString, "7", "20", { ship_on: "" });
  const alsoCleared = emptyString.calls.find((call) => call.text.includes("UPDATE documents"));
  assert.equal(alsoCleared.values.at(-1), null);

  const invalid = updateClient();
  await assert.rejects(
    updateDocument(invalid, "7", "20", { ship_on: "2026-13-40" }),
    (error) => error instanceof DocumentValidationError && error.details.ship_on[0] === "はYYYY-MM-DD形式で指定してください",
  );
  assert.equal(invalid.calls.some((call) => call.text.includes("UPDATE documents")), false);
});

test("document update sets and clears closed_at via closed flag", async () => {
  const client = updateClient();
  await updateDocument(client, "7", "20", { closed: true });
  const update = client.calls.find((call) => call.text.includes("UPDATE documents"));
  assert.ok(update.values[9] instanceof Date);

  const stillClosed = updateClient({ closed_at: new Date("2026-09-20T00:00:00Z") });
  await updateDocument(stillClosed, "7", "20", { closed: true });
  const kept = stillClosed.calls.find((call) => call.text.includes("UPDATE documents"));
  assert.deepEqual(kept.values[9], new Date("2026-09-20T00:00:00Z"));

  const reopen = updateClient({ closed_at: new Date("2026-09-20T00:00:00Z") });
  await updateDocument(reopen, "7", "20", { closed: false });
  const cleared = reopen.calls.find((call) => call.text.includes("UPDATE documents"));
  assert.equal(cleared.values[9], null);
});

test("document update cannot mutate another user's document", async () => {
  const calls = [];
  const client = { calls, async query(text, values) { calls.push({ text, values }); return { rows: [] }; } };
  await assert.rejects(updateDocument(client, "7", "99", { title: "変更不可" }), DocumentNotFoundError);
  assert.equal(calls.some((call) => call.text.includes("UPDATE documents")), false);
  assert.equal(calls.at(-1).text, "ROLLBACK");
});

test("document update keeps published slide validation before UPDATE", async () => {
  const client = updateClient({ document_kind: "post", post_format: "slide", publication_status: "published" });
  await assert.rejects(
    updateDocument(client, "7", "20", { slide_url: "" }),
    (error) => error instanceof DocumentValidationError && error.details.slide_url[0] === "をスライド投稿に設定してください",
  );
  assert.equal(client.calls.some((call) => call.text.includes("UPDATE documents")), false);
  assert.equal(client.calls.at(-1).text, "ROLLBACK");
});

test("document deletion removes its polymorphic vault embedding before the owned document atomically", async () => {
  const calls = [];
  const client = { calls, async query(text, values) {
    calls.push({ text, values });
    if (text.includes("FROM documents") && text.includes("FOR UPDATE")) return { rows: [{ id: "20" }] };
    return { rows: [] };
  } };

  await deleteDocument(client, "7", "20");

  assert.deepEqual(calls.map((call) => call.text.trim().split(/\s+/).slice(0, 3).join(" ")), [
    "BEGIN", "SELECT id::text, protection_enabled", "DELETE FROM documents", "COMMIT",
  ]);
  assert.deepEqual(calls[2].values, ["7", "20"]);
});

test("document deletion cannot delete another user's document or its embedding", async () => {
  const calls = [];
  const client = { calls, async query(text, values) { calls.push({ text, values }); return { rows: [] }; } };
  await assert.rejects(deleteDocument(client, "7", "99"), DocumentNotFoundError);
  assert.equal(calls.some((call) => call.text.includes("DELETE FROM")), false);
  assert.equal(calls.at(-1).text, "ROLLBACK");
});

function publishClient(locked = {}) {
  const calls = [];
  return { calls, async query(text, values) {
    calls.push({ text, values });
    if (text.includes("FROM documents d") && text.includes("FOR UPDATE")) return { rows: [{
      id: "20", title: "公開する判断", post_format: "article", excerpt: "公開本文",
      slide_url: null, publication_status: "draft", published_at: null, slug: null,
      username: "shipper", ...locked,
    }] };
    if (text.includes("FROM documents d")) return { rows: [documentRow({
      document_kind: "post", publication_status: "published", published_at: new Date("2026-09-12T01:00:00Z"),
      slug: "shipper-post-20",
    })] };
    return { rows: [] };
  } };
}

test("document publishing makes a Japanese-titled draft public with the Rails fallback slug atomically", async () => {
  const client = publishClient();
  const notifications = [];
  const result = await publishDocument(client, "7", "20", () => notifications.push(client.calls.at(-1).text));
  assert.deepEqual(notifications, ["COMMIT"]);
  const update = client.calls.find((call) => call.text.includes("UPDATE documents"));
  assert.deepEqual(update.values, ["20", "shipper-post-20"]);
  assert.equal(result.document.publication_status, "published");
  assert.equal(result.public_url, "/p/shipper-post-20");
  assert.equal(client.calls[0].text, "BEGIN");
  assert.equal(client.calls.at(-1).text, "COMMIT");
});

test("document publishing parameterizes Latin titles while preserving Rails underscores", async () => {
  const client = publishClient({ title: "Résumé_Q3 Plan" });
  await publishDocument(client, "7", "20");
  const update = client.calls.find((call) => call.text.includes("UPDATE documents"));
  assert.deepEqual(update.values, ["20", "shipper-resume_q3-plan-20"]);
});

test("document publishing preserves an existing publication without another UPDATE", async () => {
  const client = publishClient({ publication_status: "published", slug: "shipper-existing-20" });
  const result = await publishDocument(client, "7", "20", () => assert.fail("unchanged publication"));
  assert.equal(result.public_url, "/p/shipper-existing-20");
  assert.equal(client.calls.some((call) => call.text.includes("UPDATE documents")), false);
  assert.equal(client.calls.at(-1).text, "COMMIT");
});

test("document publishing rejects an article without a body and keeps it private", async () => {
  const client = publishClient({ excerpt: "" });
  await assert.rejects(
    publishDocument(client, "7", "20", () => assert.fail("failed publication")),
    (error) => error instanceof DocumentValidationError && error.details.excerpt[0] === "can't be blank",
  );
  assert.equal(client.calls.some((call) => call.text.includes("UPDATE documents")), false);
  assert.equal(client.calls.at(-1).text, "ROLLBACK");
});

test("document publishing rejects a slide without its public URL", async () => {
  const client = publishClient({ post_format: "slide", excerpt: "", slide_url: null });
  await assert.rejects(
    publishDocument(client, "7", "20"),
    (error) => error instanceof DocumentValidationError && error.details.slide_url[0] === "をスライド投稿に設定してください",
  );
  assert.equal(client.calls.some((call) => call.text.includes("UPDATE documents")), false);
  assert.equal(client.calls.at(-1).text, "ROLLBACK");
});

test("document publishing cannot expose another user's draft", async () => {
  const calls = [];
  const client = { calls, async query(text, values) { calls.push({ text, values }); return { rows: [] }; } };
  await assert.rejects(publishDocument(client, "7", "99"), DocumentNotFoundError);
  assert.equal(calls.some((call) => call.text.includes("UPDATE documents")), false);
  assert.equal(calls.at(-1).text, "ROLLBACK");
});

test("a versioned document update compares the precise timestamp atomically and rejects stale writes", async () => {
  const {DocumentConflictError} = await import('../src/documents.ts');
  for (const matches of [true, false]) {
    const client = updateClient(), query = client.query;
    client.query = async (sql, values) => {
      const result = await query(sql, values);
      return typeof sql === 'string' && sql.includes('UPDATE documents') ? {...result, rowCount: matches ? 1 : 0} : result;
    };
    const save = updateDocument(client, '7', '20', {excerpt: '新しい本文', expected_updated_at: '2026-11-29T12:00:00.123456Z'});
    if (matches) await save;
    else { await assert.rejects(save, DocumentConflictError); assert.equal(client.calls.at(-1).text, 'ROLLBACK'); }
    const write = client.calls.find(c => typeof c.text === 'string' && c.text.includes('UPDATE documents'));
    assert.match(write.text, /updated_at = \$12::timestamp RETURNING id/);
    assert.equal(write.values[11], '2026-11-29T12:00:00.123456Z');
  }
});
test("invalid document versions never reach SQL and legacy saves keep their original parameter contract", async () => {
  for (const expected_updated_at of [null, 1, '', '2026-02-30T12:00:00Z', '2026-11-29', '2026-11-29T12:00:00+09:00']) {
    const client = updateClient();
    await assert.rejects(updateDocument(client, '7', '20', {expected_updated_at}), DocumentValidationError);
    assert.equal(client.calls.length, 0);
  }
  const client = updateClient(); await updateDocument(client, '7', '20', {title: '旧クライアント'});
  assert.equal(client.calls.find(c => typeof c.text === 'string' && c.text.includes('UPDATE documents')).values.length, 11);
});
