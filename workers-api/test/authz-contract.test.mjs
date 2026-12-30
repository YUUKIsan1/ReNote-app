import assert from "node:assert/strict";
import test from "node:test";

import {
  authzDbUrl,
  makeAuthzDb,
  seedCalendarEvent,
  seedCalendarList,
  seedChannel,
  seedChannelInvite,
  seedDocument,
  seedJournalEntry,
  seedMemo,
  seedNotification,
  seedProject,
  seedProjectInvite,
  seedPushSubscription,
  seedTask,
  seedUser,
} from "./helpers/authz-db.mjs";

import { changeProtection } from "../src/content-protection.ts";
import { queryDashboard } from "../src/dashboard.ts";
import { delegateMemo, queryMemos, queryMemoShow, updateMemo, deleteMemo } from "../src/memos.ts";
import { queryMemoShares, deleteMemoShare } from "../src/memo-shares.ts";
import { addMemoChannels, listMemoComments } from "../src/memo-collaboration.ts";
import {
  approveTask, createTaskDocument, deleteTask, linkTaskDocument, partialApproveTask,
  queryTaskShow, queryTasks, reviseTask, transitionTask, unlinkTaskDocument, updateTask,
} from "../src/tasks.ts";
import { importDocuments, queryImportQuota } from "../src/document-import.ts";
import { queryDocuments, queryDocumentLinkIndex, queryDocumentShow, updateDocument, deleteDocument, publishDocument } from "../src/documents.ts";
import { queryChannel, queryChannelMemos, addChannelMember, removeChannelMember, deleteChannel } from "../src/channels.ts";
import { getChannelInvite, joinChannelInvite, getChannelInvitePreview } from "../src/channel-invites.ts";
import { getProjectInvite, getProjectInvitePreview, joinProjectInvite } from "../src/project-invites.ts";
import { queryJournalEntries, queryJournalEntry, updateJournalEntry, deleteJournalEntry } from "../src/journal-entries.ts";
import { updateNotificationReadState, markAllNotificationsRead, deleteNotification, queryNotifications } from "../src/notifications.ts";
import {
  deletePushSubscription,
  PushSubscriptionValidationError,
  queryPushSubscriptions,
  upsertPushSubscription,
} from "../src/push-subscriptions.ts";
import { base64UrlEncode } from "../src/web-push.ts";
import { queryCalendar, updateCalendarList, deleteCalendarList, respondToCalendarEvent } from "../src/calendar.ts";
import { updateCalendarEvent } from "../src/calendar-event-writes.ts";
import { queryFocusSessions, transitionFocusSession } from "../src/focus-sessions.ts";
import { createFollow, deleteFollow, queryFollowNetwork } from "../src/follows.ts";
import { queryPeopleSearch } from "../src/people-search.ts";
import { queryPublicPost } from "../src/public-posts.ts";
import { queryPublicProfile } from "../src/public-profiles.ts";
import { queryPeopleInvite } from "../src/people-invites.ts";
import { queryNotionConnection } from "../src/notion-connection.ts";
import { queryGoogleCalendarConnection } from "../src/google-calendar-connection.ts";
import {
  PostgresProjectReader, updateProject, deleteProject, updateProjectBoardOrder,
} from "../src/projects.ts";
import { listProjectStatusOptions, createProjectStatusOption } from "../src/project-status-options.ts";

// Domain contract tests on real queries against real Postgres ().
// Removing a SQL owner/member condition makes these fail — they do not rely on
// mocks or on RLS as a backstop. Requires AUTHZ_TEST_DATABASE_URL (see
// test/helpers/authz-db.mjs); the whole file skips when it is unset.
const DB_READY = Boolean(authzDbUrl());

async function seededDb(t) {
  const { client } = await makeAuthzDb();
  t.after(() => client.release());
  const owner = await seedUser(client, "owner");
  const member = await seedUser(client, "member");
  const outsider = await seedUser(client, "outsider");
  return { client, owner, member, outsider };
}

// Denials must name a concrete error class so the HTTP contract is pinned:
// outsider/nonexistent access is a 404 (*NotFoundError), while an
// authenticated member blocked from an owner-only operation is a 403
// (*ForbiddenError / ChannelOwnerRequiredError). Generic Errors never pass.
function notFound(err) {
  return /NotFoundError$/.test(err?.constructor?.name ?? "");
}
function forbidden(err) {
  return /(Forbidden|OwnerRequired)Error$/.test(err?.constructor?.name ?? "");
}

// ---------- owner-scoped personal resources ----------

test("journal entry: owner reads/edits/deletes, outsider gets not-found", { skip: !DB_READY }, async (t) => {
  const { client, owner, outsider } = await seededDb(t);
  const id = await seedJournalEntry(client, owner);
  const shown = await queryJournalEntry(client, owner, id);
  assert.equal(shown.journal_entry?.id ?? shown.entry?.id ?? shown.data?.id, id);
  await assert.rejects(queryJournalEntry(client, outsider, id), notFound);
  await assert.rejects(updateJournalEntry(client, outsider, id, { body: "x" }), notFound);
  await assert.rejects(deleteJournalEntry(client, outsider, id), notFound);
  await deleteJournalEntry(client, owner, id);
  const { rows } = await client.query("SELECT id FROM journal_entries WHERE id = $1::bigint", [id]);
  assert.equal(rows.length, 0);
});

test("notification: outsider cannot mark read or delete; list scoped", { skip: !DB_READY }, async (t) => {
  const { client, owner, outsider } = await seededDb(t);
  const id = await seedNotification(client, owner);
  await assert.rejects(updateNotificationReadState(client, outsider, id, true), notFound);
  await assert.rejects(deleteNotification(client, outsider, id), notFound);
  assert.equal((await queryNotifications(client, outsider)).notifications.length, 0);
  await deleteNotification(client, owner, id);
});

test("push subscription: outsider cannot delete; list scoped", { skip: !DB_READY }, async (t) => {
  const { client, owner, outsider } = await seededDb(t);
  const id = await seedPushSubscription(client, owner);
  await assert.rejects(deletePushSubscription(client, outsider, id), notFound);
  assert.equal((await queryPushSubscriptions(client, outsider)).subscriptions.length, 0);
  await deletePushSubscription(client, owner, id);
});

// The per-user cap holds under concurrent registration: two parallel upserts
// from 9 rows must not both pass the count check (real connections, real
// advisory lock — not a stubbed interleaving).
test("push subscription: concurrent upserts cannot exceed the per-user cap", { skip: !DB_READY }, async (t) => {
  const { client, owner } = await seededDb(t);
  const { client: client2 } = await makeAuthzDb();
  t.after(() => client2.release());
  for (let i = 0; i < 9; i += 1) await seedPushSubscription(client, owner);

  const keys = {
    p256dh: base64UrlEncode(new Uint8Array([0x04, ...new Uint8Array(64).fill(1)])),
    auth: base64UrlEncode(new Uint8Array(16).fill(2)),
  };
  const results = await Promise.allSettled([
    upsertPushSubscription(client, owner, { endpoint: "https://fcm.googleapis.com/fcm/send/concurrent-a", keys }),
    upsertPushSubscription(client2, owner, { endpoint: "https://fcm.googleapis.com/fcm/send/concurrent-b", keys }),
  ]);

  const succeeded = results.filter((r) => r.status === "fulfilled").length;
  const rejected = results.filter(
    (r) => r.status === "rejected" && r.reason instanceof PushSubscriptionValidationError,
  ).length;
  assert.equal(succeeded, 1);
  assert.equal(rejected, 1);
  const { rows } = await client.query(
    "SELECT COUNT(*)::int AS count FROM push_subscriptions WHERE user_id = $1::bigint",
    [owner],
  );
  assert.equal(rows[0].count, 10);
});

test("calendar list/event: outsider cannot update, delete, or respond", { skip: !DB_READY }, async (t) => {
  const { client, owner, outsider } = await seededDb(t);
  const listId = await seedCalendarList(client, owner);
  const eventId = await seedCalendarEvent(client, owner, listId);
  await assert.rejects(updateCalendarList(client, outsider, listId, { name: "x" }), notFound);
  await assert.rejects(deleteCalendarList(client, outsider, listId), notFound);
  await assert.rejects(respondToCalendarEvent(client, outsider, eventId, "accepted"), notFound);
  await deleteCalendarList(client, owner, listId);
});

test("focus session: transition restricted to owner", { skip: !DB_READY }, async (t) => {
  const { client, owner, outsider } = await seededDb(t);
  const { rows } = await client.query(
    `INSERT INTO focus_sessions (user_id, status, started_at, planned_seconds, created_at, updated_at)
     VALUES ($1::bigint, 'running', CURRENT_TIMESTAMP, 1500, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP) RETURNING id::text`,
    [owner],
  );
  const id = rows[0].id;
  await assert.rejects(transitionFocusSession(client, outsider, id, "complete"), notFound);
  await transitionFocusSession(client, owner, id, "complete");
});

test("follows: cannot delete another user's follow", { skip: !DB_READY }, async (t) => {
  const { client, owner, member, outsider } = await seededDb(t);
  const { rows: m } = await client.query("SELECT username FROM users WHERE id = $1::bigint", [member]);
  await createFollow(client, owner, { username: m[0].username });
  await assert.rejects(deleteFollow(client, outsider, member), notFound);
  await deleteFollow(client, owner, member);
  const { rows } = await client.query("SELECT id FROM follows WHERE follower_id = $1::bigint", [owner]);
  assert.equal(rows.length, 0);
});

// ---------- member-scoped project resources ----------

test("task: owner and project member can read; outsider gets not-found", { skip: !DB_READY }, async (t) => {
  const { client, owner, member, outsider } = await seededDb(t);
  const projectId = await seedProject(client, owner, "P", { memberIds: [member] });
  const taskId = await seedTask(client, owner, { projectId });
  assert.equal((await queryTaskShow(client, owner, taskId)).task.id, taskId);
  assert.equal((await queryTaskShow(client, member, taskId)).task.id, taskId);
  const draft = await seedDocument(client, owner, { projectId, title: "非公開の下書き" });
  await client.query("UPDATE documents SET source_task_id=$1 WHERE id=$2", [taskId, draft]);
  assert.deepEqual((await queryTaskShow(client, owner, taskId)).task.related_documents.map(d => d.id), [draft]);
  assert.deepEqual((await queryTaskShow(client, member, taskId)).task.related_documents, []);
  await assert.rejects(queryTaskShow(client, outsider, taskId), notFound);
});

test("task related documents follow both current projects, including two unassigned rows", { skip: !DB_READY }, async t => {
  const { client, owner } = await seededDb(t);
  const original = await seedProject(client, owner, "Original");
  const destination = await seedProject(client, owner, "Destination");
  const task = await seedTask(client, owner, { projectId: original });
  const draft = await seedDocument(client, owner);
  const related = async () => (await queryTaskShow(client, owner, task)).task.related_documents.map(d => d.id);
  const moveDraft = project => client.query("UPDATE documents SET project_id=$1 WHERE id=$2", [project,draft]);
  const moveTask = project => client.query("UPDATE tasks SET project_id=$1 WHERE id=$2", [project,task]);
  await linkTaskDocument(client, owner, task, draft);
  assert.deepEqual(await related(), [draft]);
  await moveDraft(destination);
  assert.deepEqual(await related(), []);
  await moveTask(destination);
  assert.deepEqual(await related(), [draft]);
  await moveTask(original);
  assert.deepEqual(await related(), []);
  await moveTask(null);
  assert.deepEqual(await related(), []);
  await moveDraft(null);
  assert.deepEqual(await related(), [draft]);
  await moveTask(original);
  assert.deepEqual(await related(), []);
});

test("task: outsider cannot update, transition, or delete", { skip: !DB_READY }, async (t) => {
  const { client, owner, outsider } = await seededDb(t);
  const projectId = await seedProject(client, owner);
  const taskId = await seedTask(client, owner, { projectId });
  await assert.rejects(updateTask(client, outsider, taskId, { title: "hijack" }), notFound);
  await assert.rejects(transitionTask(client, outsider, taskId, { status: "done" }), notFound);
  await assert.rejects(deleteTask(client, outsider, taskId), notFound);
  const { rows } = await client.query("SELECT title FROM tasks WHERE id = $1::bigint", [taskId]);
  assert.equal(rows[0].title, "Task");
});

test("task deletion persists and preserves linked Documents and Focus sessions", { skip: !DB_READY }, async (t) => {
  const { client, owner } = await seededDb(t);
  const projectId = await seedProject(client, owner);
  const taskId = await seedTask(client, owner, { projectId });
  const documentId = await seedDocument(client, owner, { projectId });
  await client.query("UPDATE documents SET source_task_id=$1 WHERE id=$2", [taskId, documentId]);
  const focus = await client.query(`INSERT INTO focus_sessions(user_id,task_id,status,started_at,planned_seconds,created_at,updated_at)
    VALUES($1,$2,'running',CURRENT_TIMESTAMP,1500,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP) RETURNING id`, [owner, taskId]);
  await client.query(`INSERT INTO task_status_events(task_id,event_type,to_status,created_at,updated_at)
    VALUES($1,'created','pending',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)`, [taskId]);
  await deleteTask(client, owner, taskId);
  await assert.rejects(queryTaskShow(client, owner, taskId), notFound);
  assert.equal((await client.query("SELECT count(*)::int n FROM tasks WHERE id=$1", [taskId])).rows[0].n, 0);
  assert.equal((await client.query("SELECT count(*)::int n FROM task_status_events WHERE task_id=$1", [taskId])).rows[0].n, 0);
  const document = (await client.query("SELECT source_task_id FROM documents WHERE id=$1", [documentId])).rows;
  assert.equal(document.length, 1); assert.equal(document[0].source_task_id, null);
  const session = (await client.query("SELECT task_id FROM focus_sessions WHERE id=$1", [focus.rows[0].id])).rows;
  assert.equal(session.length, 1); assert.equal(session[0].task_id, null);
});

test("task write ops: outsider cannot approve, revise, or manage task documents", { skip: !DB_READY }, async (t) => {
  const { client, owner, outsider } = await seededDb(t);
  const projectId = await seedProject(client, owner);
  const taskId = await seedTask(client, owner, { projectId });
  const docId = await seedDocument(client, owner, { projectId });
  await assert.rejects(approveTask(client, outsider, taskId), notFound);
  await assert.rejects(partialApproveTask(client, outsider, taskId, []), notFound);
  await assert.rejects(reviseTask(client, outsider, taskId, "note"), notFound);
  await assert.rejects(createTaskDocument(client, outsider, taskId, { title: "hijack" }), notFound);
  await assert.rejects(linkTaskDocument(client, outsider, taskId, docId), notFound);
  await assert.rejects(unlinkTaskDocument(client, outsider, taskId, docId), notFound);
});

// Task document ops are member-scoped (visibleTaskForDocumentWrite allows
// owner OR project member): a member materializing a document must succeed.
test("task write ops: project member can materialize a task document", { skip: !DB_READY }, async (t) => {
  const { client, owner, member } = await seededDb(t);
  const projectId = await seedProject(client, owner, "P", { memberIds: [member] });
  const taskId = await seedTask(client, owner, { projectId });
  const result = await createTaskDocument(client, member, taskId, { title: "member doc" });
  assert.equal(result.document.title, "member doc");
});

// Documents are owner-scoped even for project members — every documents query
// filters d.user_id = caller. If member access is ever added, these tests must
// change deliberately.
test("document: owner reads; project member and outsider get not-found", { skip: !DB_READY }, async (t) => {
  const { client, owner, member, outsider } = await seededDb(t);
  const projectId = await seedProject(client, owner, "P", { memberIds: [member] });
  const docId = await seedDocument(client, owner, { projectId });
  assert.equal((await queryDocumentShow(client, owner, docId)).document.id, docId);
  await assert.rejects(queryDocumentShow(client, member, docId), notFound);
  await assert.rejects(queryDocumentShow(client, outsider, docId), notFound);
});

test("document: outsider cannot update, delete, or publish", { skip: !DB_READY }, async (t) => {
  const { client, owner, outsider } = await seededDb(t);
  const projectId = await seedProject(client, owner);
  const docId = await seedDocument(client, owner, { projectId });
  await assert.rejects(updateDocument(client, outsider, docId, { title: "hijack" }), notFound);
  await assert.rejects(deleteDocument(client, outsider, docId), notFound);
  await assert.rejects(publishDocument(client, outsider, docId), notFound);
  const { rows } = await client.query("SELECT publication_status FROM documents WHERE id = $1::bigint", [docId]);
  assert.equal(rows[0].publication_status, "draft");
});

test("memo: owner/sharee/channel-member can read; outsider gets not-found", { skip: !DB_READY }, async (t) => {
  const { client, owner, member, outsider } = await seededDb(t);
  const { id: channelId } = await seedChannel(client, owner, { memberIds: [member] });
  const sharee = await seedUser(client, "sharee");
  const memoId = await seedMemo(client, owner, { sharedWith: [sharee] });
  await client.query(
    `INSERT INTO memo_channels (memo_id, channel_id, source, created_at, updated_at) VALUES ($1::bigint, $2::bigint, 'user', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
    [memoId, channelId],
  );
  assert.equal((await queryMemoShow(client, owner, memoId)).memo.id, memoId);
  assert.equal((await queryMemoShow(client, sharee, memoId)).memo.id, memoId);
  assert.equal((await queryMemoShow(client, member, memoId)).memo.id, memoId);
  await assert.rejects(queryMemoShow(client, outsider, memoId), notFound);
});

test("memo: outsiders/sharees cannot update/delete; share management is owner-only", { skip: !DB_READY }, async (t) => {
  const { client, owner, member, outsider } = await seededDb(t);
  const memoId = await seedMemo(client, owner, { sharedWith: [member] });
  await assert.rejects(updateMemo(client, outsider, memoId, { memo_text: "hijack" }), notFound);
  await assert.rejects(deleteMemo(client, outsider, memoId), notFound);
  await assert.rejects(updateMemo(client, member, memoId, { memo_text: "hijack" }), notFound);
  await assert.rejects(queryMemoShares(client, member, memoId), notFound);
  const { rows: shares } = await client.query("SELECT id::text FROM memo_shares WHERE memo_id = $1::bigint", [memoId]);
  await deleteMemoShare(client, owner, memoId, shares[0].id);
  await assert.rejects(queryMemoShow(client, member, memoId), notFound);
});

test("memo channel attach: member cannot attach another user's memo", { skip: !DB_READY }, async (t) => {
  const { client, owner, member } = await seededDb(t);
  const memoId = await seedMemo(client, owner);
  const { id: memberChannelId } = await seedChannel(client, member);
  await assert.rejects(addMemoChannels(client, member, memoId, [memberChannelId]), notFound);
  const { rows } = await client.query("SELECT id FROM memo_channels WHERE memo_id = $1::bigint", [memoId]);
  assert.equal(rows.length, 0);
});

test("channel: member reads, outsider gets not-found; writes are owner-only", { skip: !DB_READY }, async (t) => {
  const { client, owner, member, outsider } = await seededDb(t);
  const { slug } = await seedChannel(client, owner, { memberIds: [member] });
  assert.equal((await queryChannel(client, member, slug)).data.slug, slug);
  await assert.rejects(queryChannel(client, outsider, slug), notFound);
  await assert.rejects(deleteChannel(client, member, slug), forbidden);
  await assert.rejects(deleteChannel(client, outsider, slug), notFound);
  const { rows: u } = await client.query("SELECT username FROM users WHERE id = $1::bigint", [outsider]);
  await assert.rejects(addChannelMember(client, member, slug, { username: u[0].username }), forbidden);
  await assert.rejects(addChannelMember(client, outsider, slug, { username: u[0].username }), notFound);
});

test("channel member removal: only channel owner", { skip: !DB_READY }, async (t) => {
  const { client, owner, member, outsider } = await seededDb(t);
  const { slug, id: channelId } = await seedChannel(client, owner, { memberIds: [member] });
  await assert.rejects(removeChannelMember(client, outsider, slug, member), notFound);
  await removeChannelMember(client, owner, slug, member);
  const { rows } = await client.query(
    "SELECT id FROM channel_memberships WHERE channel_id = $1::bigint AND user_id = $2::bigint",
    [channelId, member],
  );
  assert.equal(rows.length, 0);
});

// ---------- invite boundary ----------

test("project invite: non-owner member forbidden; preview public; join grants membership", { skip: !DB_READY }, async (t) => {
  const { client, owner, member, outsider } = await seededDb(t);
  const projectId = await seedProject(client, owner, "P", { memberIds: [member] });
  const token = await seedProjectInvite(client, projectId, owner);
  assert.equal((await getProjectInvite(client, owner, projectId)).invite.token, token);
  await assert.rejects(getProjectInvite(client, member, projectId), forbidden);
  await assert.rejects(getProjectInvite(client, outsider, projectId), notFound);
  const preview = await getProjectInvitePreview(client, token);
  assert.equal(preview.invite.project.name, "P");
  await assert.rejects(getProjectInvitePreview(client, "no-such-token"), notFound);
  const joined = await joinProjectInvite(client, outsider, token);
  assert.equal(joined.already_member, false);
  const taskId = await seedTask(client, owner, { projectId });
  assert.equal((await queryTaskShow(client, outsider, taskId)).task.id, taskId);
});

test("channel invite: owner manages, preview public, join grants membership", { skip: !DB_READY }, async (t) => {
  const { client, owner, member, outsider } = await seededDb(t);
  const { slug, id: channelId } = await seedChannel(client, owner, { memberIds: [member] });
  const token = await seedChannelInvite(client, channelId, owner);
  assert.equal((await getChannelInvite(client, owner, slug)).invite.token, token);
  await assert.rejects(getChannelInvite(client, member, slug), forbidden);
  const preview = await getChannelInvitePreview(client, token);
  assert.equal(preview.invite.channel.slug, slug);
  const joined = await joinChannelInvite(client, outsider, token);
  assert.equal(joined.already_member, false);
  assert.equal((await queryChannel(client, outsider, slug)).data.slug, slug);
});

// ---------- authenticated-any / public ----------

test("people search: returns matching users for any authenticated caller", { skip: !DB_READY }, async (t) => {
  const { client, owner, outsider } = await seededDb(t);
  const { rows: u } = await client.query("SELECT username FROM users WHERE id = $1::bigint", [owner]);
  const result = await queryPeopleSearch(client, outsider, u[0].username);
  assert.ok(result.results.some((p) => p.username === u[0].username));
});

test("public post: published visible anonymously, draft is not", { skip: !DB_READY }, async (t) => {
  const { client, owner } = await seededDb(t);
  const docId = await seedDocument(client, owner, { title: "Pub", publicationStatus: "published" });
  const pubSlug = `pub-${crypto.randomUUID()}`;
  await client.query("UPDATE documents SET slug = $2 WHERE id = $1::bigint", [docId, pubSlug]);
  const anon = await queryPublicPost(client, pubSlug);
  assert.equal(anon.post.slug, pubSlug);
  const draftId = await seedDocument(client, owner, { title: "Draft" });
  const draftSlug = `draft-${crypto.randomUUID()}`;
  await client.query("UPDATE documents SET slug = $2 WHERE id = $1::bigint", [draftId, draftSlug]);
  await assert.rejects(queryPublicPost(client, draftSlug), notFound);
});

test("public profile: resolves by username only", { skip: !DB_READY }, async (t) => {
  const { client, owner } = await seededDb(t);
  const { rows: u } = await client.query("SELECT username FROM users WHERE id = $1::bigint", [owner]);
  const profile = await queryPublicProfile(client, u[0].username);
  assert.equal(profile.profile.username, u[0].username);
  await assert.rejects(queryPublicProfile(client, "no-such-user"), notFound);
});

test("people invite: resolves by public_id only", { skip: !DB_READY }, async (t) => {
  const { client, owner } = await seededDb(t);
  const { rows } = await client.query("SELECT public_id FROM users WHERE id = $1::bigint", [owner]);
  const invite = await queryPeopleInvite(client, rows[0].public_id);
  assert.ok(invite.invite);
  await assert.rejects(queryPeopleInvite(client, "rn_0000000000"), notFound);
});

// ---------- projects: member-scoped reads, owner-scoped writes ----------

test("project list/show: owner and member see the project, outsider gets nothing", { skip: !DB_READY }, async (t) => {
  const { client, owner, member, outsider } = await seededDb(t);
  const projectId = await seedProject(client, owner, "Shared P", { memberIds: [member] });
  const readerFor = (userId) => new PostgresProjectReader(client, userId);
  assert.ok((await readerFor(owner).list({})).projects.some((p) => p.id === projectId));
  assert.ok((await readerFor(member).list({})).projects.some((p) => p.id === projectId));
  assert.equal((await readerFor(outsider).list({})).projects.length, 0);
  assert.equal((await readerFor(member).show(projectId)).project.id, projectId);
  await assert.rejects(readerFor(outsider).show(projectId), notFound);
});

test("project update: owner edits, member is forbidden, outsider gets not-found", { skip: !DB_READY }, async (t) => {
  const { client, owner, member, outsider } = await seededDb(t);
  const projectId = await seedProject(client, owner, "P", { memberIds: [member] });
  await assert.rejects(updateProject(client, member, projectId, { name: "hijack" }), forbidden);
  await assert.rejects(updateProject(client, outsider, projectId, { name: "hijack" }), notFound);
  const updated = await updateProject(client, owner, projectId, { name: "Renamed" });
  assert.equal(updated.project.name, "Renamed");
});

test("project delete: owner-only — member and outsider get not-found", { skip: !DB_READY }, async (t) => {
  const { client, owner, member, outsider } = await seededDb(t);
  const projectId = await seedProject(client, owner, "P", { memberIds: [member] });
  const taskId = await seedTask(client, owner, { projectId });
  const memoId = await seedMemo(client, owner, { projectId });
  const documentId = await seedDocument(client, owner, { projectId });
  await seedProjectInvite(client, projectId, owner);
  const { rows: [option] } = await client.query(
    `INSERT INTO project_status_options
       (project_id, key, name, canonical_status, category, created_at, updated_at)
     VALUES ($1, 'in_progress', '進行中', 'in_progress', 'in_progress', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
     RETURNING id`, [projectId],
  );
  await client.query("UPDATE tasks SET project_status_option_id = $1 WHERE id = $2", [option.id, taskId]);
  await assert.rejects(deleteProject(client, member, projectId), notFound);
  await assert.rejects(deleteProject(client, outsider, projectId), notFound);
  await deleteProject(client, owner, projectId);
  const { rows } = await client.query("SELECT id FROM projects WHERE id = $1::bigint", [projectId]);
  assert.equal(rows.length, 0);
  for (const [table, id] of [["tasks", taskId], ["memos", memoId], ["documents", documentId]]) {
    const { rows: preserved } = await client.query(`SELECT project_id FROM ${table} WHERE id = $1`, [id]);
    assert.deepEqual(preserved, [{ project_id: null }], `${table} content must remain after Project deletion`);
  }
  const { rows: [task] } = await client.query("SELECT project_status_option_id FROM tasks WHERE id = $1", [taskId]);
  assert.equal(task.project_status_option_id, null);
  for (const table of ["project_memberships", "project_invites", "project_status_options"]) {
    const { rows: remaining } = await client.query(`SELECT id FROM ${table} WHERE project_id = $1`, [projectId]);
    assert.equal(remaining.length, 0);
  }
});

test("project inbox: member reads, outsider gets not-found", { skip: !DB_READY }, async (t) => {
  const { client, owner, member, outsider } = await seededDb(t);
  const projectId = await seedProject(client, owner, "P", { memberIds: [member] });
  const readerFor = (userId) => new PostgresProjectReader(client, userId);
  assert.equal((await readerFor(member).inbox(projectId)).project.id, projectId);
  await assert.rejects(readerFor(outsider).inbox(projectId), notFound);
});

test("board order: member reaches the lane check, outsider gets not-found", { skip: !DB_READY }, async (t) => {
  const { client, owner, member, outsider } = await seededDb(t);
  const projectId = await seedProject(client, owner, "P", { memberIds: [member] });
  await assert.rejects(
    updateProjectBoardOrder(client, outsider, projectId, { target_section_key: "in_motion", moved_task_id: "1", task_ids: ["1"] }),
    notFound,
  );
  // A member passes the membership check and fails on lane validation instead —
  // that pins the member-scoped (not owner-scoped) contract of this route.
  await assert.rejects(
    updateProjectBoardOrder(client, member, projectId, { target_section_key: "bogus_lane", moved_task_id: "1", task_ids: ["1"] }),
    (err) => err?.constructor?.name === "ProjectBoardOrderError",
  );
});

test("project status options: list and manage are owner-only", { skip: !DB_READY }, async (t) => {
  const { client, owner, member, outsider } = await seededDb(t);
  const projectId = await seedProject(client, owner, "P", { memberIds: [member] });
  assert.ok(Array.isArray((await listProjectStatusOptions(client, owner, projectId)).status_options));
  await assert.rejects(listProjectStatusOptions(client, member, projectId), forbidden);
  await assert.rejects(listProjectStatusOptions(client, outsider, projectId), notFound);
  const option = { name: "Review", category: "in_motion", color: "amber", position: 1 };
  await assert.rejects(createProjectStatusOption(client, member, projectId, option), forbidden);
  await assert.rejects(createProjectStatusOption(client, outsider, projectId, option), notFound);
});

test("task list: project member sees tasks, outsider gets not-found", { skip: !DB_READY }, async (t) => {
  const { client, owner, member, outsider } = await seededDb(t);
  const projectId = await seedProject(client, owner, "P", { memberIds: [member] });
  const taskId = await seedTask(client, owner, { projectId });
  const memberTasks = await queryTasks(client, member, { projectId });
  assert.ok(memberTasks.tasks.some((task) => task.id === taskId));
  await assert.rejects(queryTasks(client, outsider, { projectId }), notFound);
});

test("memo protection hides the delegation-time title after edits and restores only cleared snapshots", { skip: !DB_READY }, async t => {
  const { client, owner, member } = await seededDb(t);
  const projectId = await seedProject(client, owner, "P", { memberIds: [member] });
  const access = { secret: crypto.randomUUID(), session: { kind: "browser", authentication: {
    aal: "aal2", methods: [{ method: "totp", timestamp: Math.floor(Date.now() / 1000) }],
  } } };
  const original = "委託時の本文🌙" + "あ".repeat(40);
  const label = "観察ノート";
  const id = await seedMemo(client, owner, { projectId, text: original });
  const { task } = await delegateMemo(client, owner, id);
  assert.equal(task.title, [...original].slice(0, 36).join(""));
  const { task: renamed } = await delegateMemo(client, owner, id);
  await updateTask(client, owner, renamed.id, { title: "手動で変更した名前" });
  const empty = await seedTask(client, owner, { projectId, title: "本文なし" });
  // A task can also carry the original automatic title after its own snapshot is cleared.
  const { task: suggestionOnly } = await delegateMemo(client, owner, id);
  await updateTask(client, owner, suggestionOnly.id, { source_memo_text: "" });
  await client.query("UPDATE tasks SET source_memo_id=$1 WHERE id=$2", [id, empty]);
  const snapshot = async taskId =>
    (await client.query("SELECT title, source_memo_text FROM tasks WHERE id=$1", [taskId])).rows[0];

  await updateMemo(client, owner, id, { memo_text: "委託後の本文" });
  assert.equal((await snapshot(task.id)).source_memo_text, original);
  await changeProtection(client, owner, "memo", id, { enabled: true, protection_label: label }, access);
  assert.deepEqual(await snapshot(task.id), { title: label, source_memo_text: "" });
  assert.deepEqual(await snapshot(suggestionOnly.id), { title: label, source_memo_text: "" });
  assert.deepEqual(await snapshot(renamed.id), { title: "手動で変更した名前", source_memo_text: "" });
  for (const viewer of [owner, member]) {
    const list = await queryTasks(client, viewer, { projectId });
    assert.equal(list.tasks.find(row => row.id === task.id)?.title, label);
    assert.doesNotMatch(JSON.stringify(list), /委託時の本文|委託後の本文/);
    assert.doesNotMatch(JSON.stringify(await queryDashboard(client, viewer)), /委託時の本文|委託後の本文/);
    assert.equal((await queryTasks(client, viewer, { projectId, q: "委託時の本文" })).tasks.length, 0);
  }

  await updateMemo(client, owner, id, { memo_text: "保護中の更新" }, access);
  await changeProtection(client, owner, "memo", id, { enabled: false }, access);
  assert.equal((await snapshot(task.id)).source_memo_text, "保護中の更新");
  assert.equal((await snapshot(renamed.id)).title, "手動で変更した名前");
  assert.equal((await snapshot(empty)).source_memo_text, "");
  assert.equal((await snapshot(suggestionOnly.id)).source_memo_text, "");
  const pending = await client.query("SELECT id FROM tasks WHERE source_memo_id=$1 AND source_memo_text_redacted", [id]);
  assert.equal(pending.rowCount, 0);

  await changeProtection(client, owner, "memo", id, { enabled: true, protection_label: label }, access);
  await deleteMemo(client, owner, id, access);
  const detached = await client.query("SELECT source_memo_id, source_memo_text_redacted FROM tasks WHERE id=$1", [task.id]);
  assert.deepEqual(detached.rows[0], { source_memo_id: null, source_memo_text_redacted: false });
});

test("memo protection recognizes snapshot titles without a saved suggestion", { skip: !DB_READY }, async t => {
  const { client, owner } = await seededDb(t);
  const id = await seedMemo(client, owner, { text: "書き換え後" });
  const title = "委託時の見出し";
  const taskId = await seedTask(client, owner, { title });
  await client.query("UPDATE tasks SET source_memo_id=$1, source_memo_text=$2 WHERE id=$3", [id, title, taskId]);
  await changeProtection(client, owner, "memo", id, { enabled: true, protection_label: "保護ラベル" }, {
    secret: crypto.randomUUID(), session: { kind: "browser", authentication: {
      aal: "aal2", methods: [{ method: "totp", timestamp: Math.floor(Date.now() / 1000) }],
    } },
  });
  assert.equal((await queryTaskShow(client, owner, taskId)).task.title, "保護ラベル");
});

// A shared task exposes its source memo's body only to users who can read the
// memo itself (). Everyone else gets the delegation-time snapshot stored
// on the task — not later edits the owner makes to their private memo.
test("task source memo: member sees the delegation snapshot, not later edits to a private memo", { skip: !DB_READY }, async (t) => {
  const { client, owner, member } = await seededDb(t);
  const projectId = await seedProject(client, owner, "P", { memberIds: [member] });
  const memoId = await seedMemo(client, owner, { projectId, text: "共有するsnapshot" });
  const { task } = await delegateMemo(client, owner, memoId);
  await updateMemo(client, owner, memoId, { memo_text: "後から書いた非公開内容" });

  const show = await queryTaskShow(client, member, task.id);
  assert.equal(show.task.source_memo_text, "共有するsnapshot");
  assert.equal(show.task.source_memo.memo_text, "共有するsnapshot");

  const list = await queryTasks(client, member, { projectId });
  assert.equal(list.tasks.find((entry) => entry.id === task.id).source_memo.memo_text, "共有するsnapshot");

  // Search must not match on the unreadable live body either.
  assert.equal((await queryTasks(client, member, { projectId, q: "非公開" })).tasks.length, 0);

  const reader = new PostgresProjectReader(client, member);
  const projectTasks = await reader.tasks(projectId, { limit: 50, story: false });
  assert.equal(projectTasks.tasks.find((entry) => entry.id === task.id).source_memo.memo_text, "共有するsnapshot");
  const inbox = await reader.inbox(projectId);
  const inboxTask = inbox.sections.flatMap((section) => section.tasks).find((entry) => entry.id === task.id);
  assert.equal(inboxTask.source_memo.memo_text, "共有するsnapshot");

  // The owner keeps seeing the live body.
  const ownerShow = await queryTaskShow(client, owner, task.id);
  assert.equal(ownerShow.task.source_memo.memo_text, "後から書いた非公開内容");
});

test("task source memo: members the memo is shared with see the live body", { skip: !DB_READY }, async (t) => {
  const { client, owner, member } = await seededDb(t);
  const projectId = await seedProject(client, owner, "P", { memberIds: [member] });

  // memo_shares recipient.
  const memoId = await seedMemo(client, owner, { projectId, text: "snapshot", sharedWith: [member] });
  const { task } = await delegateMemo(client, owner, memoId);
  await updateMemo(client, owner, memoId, { memo_text: "共有済みなので最新も見える" });
  const show = await queryTaskShow(client, member, task.id);
  assert.equal(show.task.source_memo.memo_text, "共有済みなので最新も見える");

  // Channel share with a 'user' source.
  const channel = await seedChannel(client, owner, { slug: "chan", memberIds: [member] });
  const channelMemoId = await seedMemo(client, owner, { projectId, text: "channel snapshot" });
  await client.query(`INSERT INTO memo_channels (memo_id, channel_id, source, created_at, updated_at)
    VALUES ($1::bigint, $2::bigint, 'user', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`, [channelMemoId, channel.id]);
  const delegated = await delegateMemo(client, owner, channelMemoId);
  await updateMemo(client, owner, channelMemoId, { memo_text: "チャンネル共有の最新" });
  const channelShow = await queryTaskShow(client, member, delegated.task.id);
  assert.equal(channelShow.task.source_memo.memo_text, "チャンネル共有の最新");
});

// ---------- list reads stay scoped to the caller ----------

test("memo list: owner and sharee see the memo, outsider sees nothing", { skip: !DB_READY }, async (t) => {
  const { client, owner, member, outsider } = await seededDb(t);
  const memoId = await seedMemo(client, owner, { sharedWith: [member] });
  assert.ok((await queryMemos(client, owner, {})).memos.some((m) => m.id === memoId));
  assert.ok((await queryMemos(client, member, {})).memos.some((m) => m.id === memoId));
  assert.equal((await queryMemos(client, outsider, {})).memos.length, 0);
});

test("memo comments: reader-scoped — outsider gets not-found", { skip: !DB_READY }, async (t) => {
  const { client, owner, member, outsider } = await seededDb(t);
  const memoId = await seedMemo(client, owner, { sharedWith: [member] });
  assert.ok(Array.isArray((await listMemoComments(client, member, memoId)).comments));
  await assert.rejects(listMemoComments(client, outsider, memoId), notFound);
});

test("document list: owner-only even for project members", { skip: !DB_READY }, async (t) => {
  const { client, owner, member, outsider } = await seededDb(t);
  const projectId = await seedProject(client, owner, "P", { memberIds: [member] });
  const docId = await seedDocument(client, owner, { projectId });
  const ownerList = await queryDocuments(client, owner, { projectId, paginate: false });
  assert.ok(ownerList.documents.some((d) => d.id === docId));
  // projectId filtering requires an OWNED project — members/outsiders get 404.
  await assert.rejects(queryDocuments(client, member, { projectId, paginate: false }), notFound);
  await assert.rejects(queryDocuments(client, outsider, { projectId, paginate: false }), notFound);
  assert.equal((await queryDocuments(client, outsider, { paginate: false })).documents.length, 0);
});

test("document link index: owner-only even for project members", { skip: !DB_READY }, async (t) => {
  const { client, owner, member, outsider } = await seededDb(t);
  const projectId = await seedProject(client, owner, "P", { memberIds: [member] });
  const docId = await seedDocument(client, owner, { projectId, title: "秘密の会議" });
  await client.query(
    "UPDATE documents SET external_source = 'obsidian', external_id = 'vault/秘密の会議.md' WHERE id = $1::bigint",
    [docId],
  );
  const ownerIndex = await queryDocumentLinkIndex(client, owner);
  assert.deepEqual(ownerIndex.documents.find((d) => d.id === docId), { id: docId, title: "秘密の会議", path: "vault/秘密の会議.md", aliases: [] });
  for (const viewer of [member, outsider]) {
    const index = await queryDocumentLinkIndex(client, viewer);
    assert.equal(index.documents.some((d) => d.id === docId || d.title === "秘密の会議"), false);
  }
});

test("document import quota: usage counts only the owner's imports and the Markdown cap is per user", { skip: !DB_READY }, async (t) => {
  const { client, owner, outsider } = await seededDb(t);
  const first = await importDocuments(client, owner, { documents: [{ path: "q/a.md", body: "あいう" }] });
  assert.equal(first.created.length, 1);
  assert.equal((await queryImportQuota(client, owner)).markdown.used_bytes, 9);
  assert.equal((await queryImportQuota(client, outsider)).markdown.used_bytes, 0);
  const big = "x".repeat(5 * 1_048_576 - 9);
  const filled = await importDocuments(client, owner, { documents: [{ path: "q/big.md", body: big.slice(0, 1_048_576) }] });
  assert.equal(filled.created.length, 1);
  await client.query(
    "UPDATE documents SET excerpt = $2 WHERE user_id = $1::bigint AND external_id = 'q/big.md'",
    [owner, big],
  );
  const over = await importDocuments(client, owner, { documents: [{ path: "q/over.md", body: "x" }] });
  assert.deepEqual(over, { created: [], skipped: [{ path: "q/over.md", reason: "quota_exceeded" }] });
  const otherUser = await importDocuments(client, outsider, { documents: [{ path: "q/over.md", body: "x" }] });
  assert.equal(otherUser.created.length, 1);
});

test("document import: owner imports into own project; re-import skips; others cannot target the project", { skip: !DB_READY }, async (t) => {
  const { client, owner, member, outsider } = await seededDb(t);
  const projectId = await seedProject(client, owner, "P", { memberIds: [member] });
  const first = await importDocuments(client, owner, {
    project_id: projectId,
    documents: [{ path: "vault/会議.md", body: "本文", tags: ["work"], aliases: ["定例"] }],
  });
  assert.equal(first.created.length, 1);
  const docId = first.created[0].id;
  const { rows } = await client.query(
    "SELECT user_id::text, project_id::text, excerpt, tags, aliases, external_source, external_id, publication_status, document_kind FROM documents WHERE id = $1::bigint",
    [docId],
  );
  assert.deepEqual(rows[0], {
    user_id: owner, project_id: projectId, excerpt: "本文", tags: ["work"], aliases: ["定例"],
    external_source: "obsidian", external_id: "vault/会議.md", publication_status: "draft", document_kind: "knowledge",
  });

  const again = await importDocuments(client, owner, { documents: [{ path: "vault/会議.md", body: "上書き" }] });
  assert.deepEqual(again, { created: [], skipped: [{ path: "vault/会議.md", reason: "exists" }] });
  assert.equal((await client.query("SELECT excerpt FROM documents WHERE id = $1::bigint", [docId])).rows[0].excerpt, "本文");

  for (const other of [member, outsider]) {
    await assert.rejects(
      importDocuments(client, other, { project_id: projectId, documents: [{ path: "x.md", body: "" }] }),
      notFound,
    );
  }
  const count = await client.query("SELECT count(*)::int AS n FROM documents WHERE project_id = $1::bigint", [projectId]);
  assert.equal(count.rows[0].n, 1);

  // 同じパスでも他のユーザーの取り込みは別物（本人単位の一意性）。owner の Document は変わらない。
  const outsiderImport = await importDocuments(client, outsider, { documents: [{ path: "vault/会議.md", body: "別人" }] });
  assert.equal(outsiderImport.created.length, 1);
  assert.notEqual(outsiderImport.created[0].id, docId);
  assert.equal((await queryDocumentLinkIndex(client, owner)).documents.find((d) => d.id === docId).aliases[0], "定例");
  assert.equal((await queryDocumentLinkIndex(client, member)).documents.some((d) => d.id === docId), false);
});

test("calendar read: outsider sees only their own (empty) calendar", { skip: !DB_READY }, async (t) => {
  const { client, owner, outsider } = await seededDb(t);
  const listId = await seedCalendarList(client, owner);
  await seedCalendarEvent(client, owner, listId);
  const range = { startAt: "2026-10-01", endAt: "2026-10-31" };
  const ownerView = await queryCalendar(client, owner, range);
  assert.ok(ownerView.lists.some((l) => l.id === listId));
  const outsiderView = await queryCalendar(client, outsider, range);
  assert.ok(outsiderView.lists.every((l) => l.id !== listId));
  assert.equal(outsiderView.events.length, 0);
});

test("calendar event update: outsider gets not-found", { skip: !DB_READY }, async (t) => {
  const { client, owner, outsider } = await seededDb(t);
  const listId = await seedCalendarList(client, owner);
  const eventId = await seedCalendarEvent(client, owner, listId);
  // Ownership is checked before input validation — outsider hits not-found
  // even with a structurally valid payload.
  const input = { calendar_list_id: listId, title: "hijack", start_at: "2026-10-09T09:00:00Z", end_at: "2026-10-09T10:00:00Z" };
  await assert.rejects(updateCalendarEvent(client, outsider, eventId, input), notFound);
  const updated = await updateCalendarEvent(client, owner, eventId, { ...input, title: "renamed" });
  assert.ok(updated);
});

test("channel memos list: member reads, outsider gets not-found", { skip: !DB_READY }, async (t) => {
  const { client, owner, member, outsider } = await seededDb(t);
  const { slug } = await seedChannel(client, owner, { memberIds: [member] });
  assert.ok(await queryChannelMemos(client, member, slug, { page: 1, perPage: 10 }));
  await assert.rejects(queryChannelMemos(client, outsider, slug, { page: 1, perPage: 10 }), notFound);
});

test("journal list: scoped to caller", { skip: !DB_READY }, async (t) => {
  const { client, owner, outsider } = await seededDb(t);
  await seedJournalEntry(client, owner);
  assert.ok((await queryJournalEntries(client, owner, {})).journal_entries.length >= 1);
  assert.equal((await queryJournalEntries(client, outsider, {})).journal_entries.length, 0);
});

test("notifications mark_all_read affects only the caller's rows", { skip: !DB_READY }, async (t) => {
  const { client, owner, outsider } = await seededDb(t);
  const id = await seedNotification(client, owner);
  await markAllNotificationsRead(client, outsider);
  const { rows } = await client.query("SELECT is_read FROM notifications WHERE id = $1::bigint", [id]);
  assert.equal(rows[0].is_read, false);
  await markAllNotificationsRead(client, owner);
  const { rows: after } = await client.query("SELECT is_read FROM notifications WHERE id = $1::bigint", [id]);
  assert.equal(after[0].is_read, true);
});

test("focus session list: scoped to caller", { skip: !DB_READY }, async (t) => {
  const { client, owner, outsider } = await seededDb(t);
  await client.query(
    `INSERT INTO focus_sessions (user_id, status, started_at, planned_seconds, created_at, updated_at)
     VALUES ($1::bigint, 'running', CURRENT_TIMESTAMP, 1500, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
    [owner],
  );
  assert.ok((await queryFocusSessions(client, owner, {})).active_session);
  assert.equal((await queryFocusSessions(client, outsider, {})).active_session, null);
});

test("follow network: scoped to caller", { skip: !DB_READY }, async (t) => {
  const { client, owner, member, outsider } = await seededDb(t);
  const { rows: m } = await client.query("SELECT username FROM users WHERE id = $1::bigint", [member]);
  await createFollow(client, owner, { username: m[0].username });
  assert.ok((await queryFollowNetwork(client, owner, "following")).following.length >= 1);
  assert.equal((await queryFollowNetwork(client, outsider, "following")).following.length, 0);
});

// ---------- integrations: connections are scoped to the owning user ----------

test("notion connection: caller sees only their own connection state", { skip: !DB_READY }, async (t) => {
  const { client, owner, outsider } = await seededDb(t);
  await client.query(
    `INSERT INTO notion_connections (user_id, access_token_ciphertext, database_id, created_at, updated_at)
     VALUES ($1::bigint, 'cipher', 'db-1', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
    [owner],
  );
  assert.equal((await queryNotionConnection(client, owner)).notion_connection.connected, true);
  assert.equal((await queryNotionConnection(client, outsider)).notion_connection.connected, false);
});

test("google calendar connection: caller sees only their own connection state", { skip: !DB_READY }, async (t) => {
  const { client, owner, outsider } = await seededDb(t);
  await client.query(
    `INSERT INTO google_calendar_connections (user_id, access_token_ciphertext, created_at, updated_at)
     VALUES ($1::bigint, 'cipher', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
    [owner],
  );
  assert.equal((await queryGoogleCalendarConnection(client, owner)).google_calendar_connection.connected, true);
  assert.equal((await queryGoogleCalendarConnection(client, outsider)).google_calendar_connection.connected, false);
});

test("project timeline: owner and member see only accessible Projects and minimal Task fields", { skip: !DB_READY }, async t => {
  const {client,owner,member,outsider}=await seededDb(t);
  const own=await seedProject(client,owner,"Timeline owner");
  const shared=await seedProject(client,member,"Timeline shared",{memberIds:[owner]});
  const hidden=await seedProject(client,outsider,"Timeline hidden");
  const ownTask=await seedTask(client,member,{projectId:own,title:"Shared author Task"});
  const sharedTask=await seedTask(client,member,{projectId:shared,title:"Member Task"});
  const hiddenTask=await seedTask(client,owner,{projectId:hidden,title:"Hidden Project Task"});
  const standalone=await seedTask(client,owner);
  await client.query("UPDATE tasks SET scheduled_at = '2026-12-28T03:45:00.123Z', description = 'body-marker', source_memo_text = 'memo-marker' WHERE id = $1",[ownTask]);
  const payload=await new PostgresProjectReader(client,owner).timeline();
  assert.deepEqual(new Set(payload.projects.map(p=>p.id)),new Set([own,shared]));
  assert.equal(payload.projects.find(p=>p.id===own).role,"owner");
  assert.equal(payload.projects.find(p=>p.id===shared).role,"editor");
  assert.deepEqual(new Set(payload.tasks.map(task=>task.id)),new Set([ownTask,sharedTask]));
  assert.ok(!payload.tasks.some(task=>[hiddenTask,standalone].includes(task.id)));
  assert.equal(payload.tasks.find(task=>task.id===ownTask).scheduled_at,"2026-12-28T03:45:00.123Z");
  assert.deepEqual(Object.keys(payload.tasks[0]).sort(),["id","project_id","title","status","status_option","scheduled_at","approved_at"].sort());
  assert.deepEqual(Object.keys(payload.projects[0]).sort(),["id","name","role","completed_at","total_task_count","completed_task_count"].sort());
  assert.doesNotMatch(JSON.stringify(payload),/body-marker|memo-marker|source_memo|description/);
  const memberView=await new PostgresProjectReader(client,member).timeline();
  assert.ok(memberView.projects.some(p=>p.id===shared));
  assert.ok(!memberView.projects.some(p=>p.id===own));
  const outsiderView=await new PostgresProjectReader(client,outsider).timeline();
  assert.ok(!outsiderView.projects.some(p=>[own,shared].includes(p.id)));
  await updateTask(client,owner,sharedTask,{scheduled_at:"2026-12-29T03:45:00Z"});
  assert.equal((await new PostgresProjectReader(client,owner).timeline()).tasks.find(task=>task.id===sharedTask).scheduled_at,"2026-12-29T03:45:00.000Z");
  await assert.rejects(updateTask(client,outsider,sharedTask,{scheduled_at:"2026-12-30T03:45:00Z"}),notFound);
});

test("project timeline: a stale deadline edit cannot update or move a task in another accessible project", { skip: !DB_READY }, async t => {
  const { client, owner, member, outsider } = await seededDb(t);
  const from = await seedProject(client, owner, "Original", { memberIds: [member] });
  const to = await seedProject(client, owner, "Destination", { memberIds: [member] });
  const id = await seedTask(client, owner, { projectId: from });
  const original = "2026-12-27T10:23:55.456Z";
  const destination = "2026-12-31T03:45:00.789Z";
  await updateTask(client, member, id, { expected_project_id: from, scheduled_at: original });
  const readTask = async () => (await new PostgresProjectReader(client, member).timeline()).tasks.find(task => task.id === id);
  assert.equal((await readTask()).scheduled_at, original);
  await updateTask(client, owner, id, { project_id: to, scheduled_at: destination });
  for (const scheduled_at of ["2026-12-28T10:23:55.456Z", ""]) {
    await assert.rejects(updateTask(client, member, id, { expected_project_id: from, scheduled_at }), notFound);
  }
  await assert.rejects(updateTask(client, outsider, id, { expected_project_id: to, scheduled_at: "" }), notFound);
  const moved = await readTask();
  assert.equal(moved.project_id, to);
  assert.equal(moved.scheduled_at, destination);
  await updateTask(client, owner, id, { expected_project_id: to, scheduled_at: "" });
  assert.equal((await readTask()).scheduled_at, null);
});

test("project timeline: a removed member cannot edit a deadline even as the task author", { skip: !DB_READY }, async t => {
  const { client, owner, member } = await seededDb(t);
  const project = await seedProject(client, owner, "Shared", { memberIds: [member] });
  const id = await seedTask(client, member, { projectId: project });
  await client.query("DELETE FROM project_memberships WHERE project_id=$1 AND user_id=$2", [project, member]);
  await assert.rejects(updateTask(client, member, id, { expected_project_id: project, scheduled_at: "2027-01-01T00:00:00Z" }), notFound);
  assert.equal((await client.query("SELECT scheduled_at FROM tasks WHERE id=$1", [id])).rows[0].scheduled_at, null);
  assert.equal((await new PostgresProjectReader(client, member).timeline()).tasks.length, 0);
});

test("document metadata, export and project counts follow both sides of a task link", {skip: !DB_READY}, async t => {
  const {client, owner} = await seededDb(t);
  const first = await seedProject(client, owner, "First");
  const second = await seedProject(client, owner, "Second");
  const task = await seedTask(client, owner, {projectId:first});
  const draft = await seedDocument(client, owner, {projectId:first});
  await client.query("UPDATE documents SET source_task_id=$1 WHERE id=$2", [task,draft]);
  const reader = new PostgresProjectReader(client, owner);
  const check = async (project, visible) => {
    const listing = await reader.listDocuments({paginate:false});
    const detail = await reader.getDocument(draft);
    for (const doc of [listing.documents.find(d => d.id === draft), detail.document]) {
      if (visible) assert.equal(doc.source_task.title, "改名後のタスク");
      else assert.equal(doc.source_task, null);
    }
    const {markdown} = await reader.getDocumentMarkdown(draft);
    assert.equal(markdown.includes("改名後のタスク"), visible);
    assert.equal(markdown.includes("source_task_id: null"), !visible);
    if (project) assert.equal((await reader.inbox(project)).progress.production.review_waiting, visible ? 1 : 0);
  };
  await client.query("UPDATE documents SET project_id=$1 WHERE id=$2", [second,draft]);
  await client.query("UPDATE tasks SET title='改名後のタスク',status='waiting_approval' WHERE id=$1", [task]);
  await check(second, false);
  await client.query("UPDATE tasks SET project_id=$1 WHERE id=$2", [second,task]);
  await check(second, true);
  await client.query("UPDATE tasks SET project_id=NULL WHERE id=$1", [task]);
  await check(second, false);
  await client.query("UPDATE documents SET project_id=NULL WHERE id=$1", [draft]);
  await check(null, true);
  await client.query("UPDATE tasks SET project_id=$1 WHERE id=$2", [first,task]);
  await check(null, false);
});
