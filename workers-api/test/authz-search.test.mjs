import assert from "node:assert/strict";
import test from "node:test";
import { parseSearch, querySearch } from "../src/search.ts";
import {
  authzDbUrl, makeAuthzDb, seedCalendarEvent, seedCalendarList, seedDocument, seedMemo,
  seedProject, seedTask, seedUser,
} from "./helpers/authz-db.mjs";

test("search respects ownership, membership and content protection", { skip: !authzDbUrl() }, async t => {
  const { client } = await makeAuthzDb();
  t.after(async () => { await client.query("ROLLBACK"); client.release(); });
  await client.query("BEGIN");
  const user = await seedUser(client, "searcher");
  const peer = await seedUser(client, "author");
  const search = async (q, options = {}) => {
    const data = await querySearch(client, user, parseSearch(new URLSearchParams({ q, ...options })));
    assert.deepEqual(data.failed_types, []);
    return data.results;
  };
  const projectId = await seedProject(client, peer, "Sample team", { memberIds: [user] });
  const shared = await seedMemo(client, peer, { text: "Sample shared", sharedWith: [user] });
  const task = await seedTask(client, peer, { projectId, title: "Plan" });
  await client.query("UPDATE tasks SET objective='Sample goal' WHERE id=$1", [task]);
  const journal = await client.query(`INSERT INTO journal_entries (user_id, entry_date, body, created_at, updated_at)
    VALUES ($1,'2026-05-03','Sample journal',now(),now()),($2,'2026-05-03','Sample hidden',now(),now()) RETURNING id::text`, [user, peer]);
  const event = await seedCalendarEvent(client, user, await seedCalendarList(client, user));
  await client.query(`UPDATE calendar_events SET description='Sample event',start_at='2026-05-03 15:00',
    end_at='2026-05-03 16:00' WHERE id=$1`, [event]);
  const busy = await seedCalendarEvent(client, peer, await seedCalendarList(client, peer));
  await client.query("UPDATE calendar_events SET title='Sample hidden', visibility='busy' WHERE id=$1", [busy]);
  await seedDocument(client, peer, { projectId, title: "Sample hidden" });
  await seedTask(client, peer, { title: "Sample hidden" });
  await seedProject(client, peer, "Sample hidden");
  await seedMemo(client, peer, { text: "Sample hidden" });
  const closed = await seedDocument(client, user, { title: "Sample hidden" });
  await client.query("UPDATE documents SET closed_at=now() WHERE id=$1", [closed]);
  const doc = await seedDocument(client, user, { title: "Sample public title" });
  const body = await seedDocument(client, user);
  await client.query(`UPDATE documents SET excerpt=repeat('前',100)||'Sample%_\\'||repeat('後',100),
    updated_at=now()+interval '1 day' WHERE id=$1`, [body]);
  const rows = await search("sample");
  assert.deepEqual(rows.map(r => [r.type,r.id]), [
    ["document",doc],["document",body],["memo",shared],["task",task],["event",event],
    ["journal",journal.rows[0].id],["project",projectId],
  ]);
  assert.equal(rows[4].date, "2026-05-04");
  assert.equal(rows[5].date, "2026-05-03");
  assert.equal(rows[3].matched_in, "objective");
  assert.equal(rows[1].snippet, "前".repeat(40) + "Sample%_\\" + "後".repeat(37));
  assert.deepEqual((await search("%_\\")).map(r => r.id), [body]);
  assert.deepEqual((await search("Sample", { types: "document", limit: "1" })).map(r => r.id), [doc]);
  await client.query("UPDATE documents SET document_kind='post' WHERE id=$1", [body]);
  assert.deepEqual((await search("Sample", { types: "document", document_kind: "knowledge" })).map(r => r.id), [doc]);

  const memo = await seedMemo(client, user, { projectId });
  const ownTask = await seedTask(client, user);
  await client.query(`UPDATE documents SET protection_enabled=true, excerpt_ciphertext='secret',
    protection_key_version=1, protected_at=now() WHERE id=$1`, [doc]);
  await client.query(`UPDATE memos SET protection_enabled=true, memo_text='', ai_suggestion='{}',
    protection_label='Sample label', memo_text_ciphertext='secret', protection_key_version=1, protected_at=now() WHERE id=$1`, [memo]);
  await client.query("UPDATE tasks SET source_memo_id=$1, source_memo_text='secret' WHERE id=$2", [memo,ownTask]);
  assert.deepEqual(await search("secret"), []);
  assert.deepEqual(await search("team", { types: "memo" }), []);
  const locked = (await search("sample")).filter(r => r.protected);
  assert.deepEqual(locked.map(r => [r.title,r.snippet]), [["Sample public title",""],["Sample label",""]]);
  assert.doesNotMatch(JSON.stringify(locked), /secret|ciphertext/);
  await client.query("DELETE FROM project_memberships WHERE user_id=$1", [user]);
  await client.query("DELETE FROM memo_shares WHERE user_id=$1", [user]);
  assert.deepEqual(await search("Sample", { types: "task,project" }), []);
  assert.deepEqual(await search("shared", { types: "memo" }), []);
});
