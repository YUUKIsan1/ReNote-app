import assert from "node:assert/strict";
import test from "node:test";
import { queryFocusSessions } from "../src/focus-sessions.ts";
import { queryJournalEntries } from "../src/journal-entries.ts";
import { queryJournalReview, reviewRange } from "../src/journal-review.ts";
import { authzDbUrl, makeAuthzDb, seedDocument, seedProject, seedUser } from "./helpers/authz-db.mjs";

test("journal review scopes Tokyo aggregates and document metadata to the owner", { skip: !authzDbUrl() }, async t => {
  const { client } = await makeAuthzDb();
  t.after(async () => { await client.query("ROLLBACK"); client.release(); });
  await client.query("BEGIN");
  const owner = await seedUser(client, "review_owner");
  const other = await seedUser(client, "review_member");
  const project = await seedProject(client, owner, "Sample", { memberIds: [other] });
  const range = reviewRange(new URLSearchParams("anchor=2024-02-29"));
  const empty = (await queryJournalReview(client, owner, range)).journal_review;
  assert.deepEqual(empty.tasks.items, []);
  assert.equal(empty.focus.days.length, 7);
  assert.equal(empty.focus.days.every(day => day.seconds === 0), true);
  // The week starts at 15:00 UTC on Sunday and ends just before 15:00 the following Sunday.
  await client.query(`INSERT INTO tasks(user_id, project_id, title, status, approved_at, created_at, updated_at)
    SELECT $1::bigint, $3::bigint, 'Task ' || i, 'approved', timestamp '2024-02-25 15:00', now(), now() FROM generate_series(1,100) i
    UNION ALL SELECT $1, NULL, 'Latest', 'approved', '2024-03-03 14:59:59.999999', now(), now()
    UNION ALL SELECT $1, NULL, 'Excluded', 'approved', '2024-03-03 15:00', now(), now()
    UNION ALL SELECT $1, NULL, 'Excluded', 'pending', NULL, now(), now()
    UNION ALL SELECT $2, $3, 'Excluded', 'approved', '2024-02-27', now(), now()`, [owner, other, project]);
  await client.query(`INSERT INTO focus_sessions(user_id, status, started_at, ended_at, duration_seconds, created_at, updated_at) VALUES
    ($1,'completed','2024-02-25 14:55','2024-02-25 15:00',300,now(),now()),
    ($1,'completed','2024-02-25 15:00','2024-02-25 15:15',900,now(),now()),
    ($1,'completed','2024-02-25 14:40','2024-02-25 14:59:59',1199,now(),now()),
    ($1,'paused','2024-02-26',NULL,120,now(),now()),
    ($2,'completed','2024-02-26','2024-02-26 00:05',300,now(),now())`, [owner, other]);
  await client.query(`INSERT INTO journal_entries(user_id, entry_date, title, body, created_at, updated_at) VALUES
    ($1,'2024-02-29','One',repeat('日',125) || '。目標を決める',now(),now()),
    ($1,'2024-02-29','Two','Example',now(),now()),
    ($1,'2024-03-03','Three','Example',now(),now()),
    ($2,'2024-02-27','Excluded','Excluded',now(),now())`, [owner, other]);
  const created = await seedDocument(client, owner);
  const changed = await seedDocument(client, owner);
  const hidden = await seedDocument(client, other, { title: "Excluded" });
  await client.query(`UPDATE documents SET created_at='2024-02-25 15:00', updated_at='2024-02-27', excerpt='Excluded'
    WHERE id IN ($1,$2)`, [created, hidden]);
  await client.query(`UPDATE documents SET created_at='2024-02-25 14:59', updated_at='2024-02-26', protection_enabled=true,
    excerpt_ciphertext='Excluded', protection_key_version=1, protected_at=now() WHERE id=$1`, [changed]);
  const { journal_review: result } = await queryJournalReview(client, owner, range);
  assert.doesNotMatch(JSON.stringify(result), /Excluded|ciphertext/);
  assert.equal(result.from, "2024-02-26");
  assert.equal(result.to, "2024-03-03");
  assert.equal(result.tasks.completed_count, 101);
  assert.equal(result.tasks.items.length, 100);
  assert.equal(result.tasks.truncated, true);
  assert.equal(result.tasks.items[0].title, "Latest");
  assert.equal(result.tasks.items[0].completed_on, "2024-03-03");
  assert.deepEqual(result.tasks.days.map(d => d.completed_count), [100,0,0,0,0,0,1]);
  assert.deepEqual(result.tasks.by_project.map(p => [p.project_name, p.completed_count]), [["Sample",100],["プロジェクトなし",1]]);
  assert.equal(result.focus.total_seconds, 1200);
  assert.deepEqual(result.focus.days.map(d => d.seconds), [1200,0,0,0,0,0,0]);
  assert.equal(result.journal.entry_count, 3);
  assert.equal(result.journal.recorded_day_count, 2);
  assert.equal(result.journal.items.find(i => i.title === "One").excerpt, "日".repeat(120));
  assert.equal(result.journal.goal_candidates[0].text, "目標を決める");
  assert.equal(result.documents.created_count, 1);
  assert.equal(result.documents.updated_count, 1);
  assert.deepEqual(result.documents.items.find(d => d.id === changed), {
    id: changed, title: "Doc", created_in_period: false, updated_in_period: true, protection_enabled: true,
  });
  const month = (await queryJournalReview(client, owner, reviewRange(new URLSearchParams("anchor=2024-02-01&period=month")))).journal_review;
  assert.equal(month.focus.days.length, 29);
  assert.equal(month.focus.total_seconds, 2399);
  assert.equal(month.journal.recorded_day_count, 1);
  assert.equal(month.tasks.completed_count, 100);

  const { summary } = await queryFocusSessions(client, owner, { includeSummary: true }, new Date("2024-02-29T12:00:00Z"));
  const { journal_entries } = await queryJournalEntries(client, owner, { from: month.from, to: month.to });
  const seconds = summary.heatmap.filter(day => day.date >= month.from && day.date <= month.to)
    .reduce((sum, day) => sum + day.seconds, 0);
  assert.equal(month.focus.total_seconds, seconds);
  assert.equal(month.journal.recorded_day_count, new Set(journal_entries.map(row => row.entry_date)).size);
});
