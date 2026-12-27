import assert from "node:assert/strict";
import { SignJWT } from "jose";
import test from "node:test";

import { createWorker } from "../src/index.ts";
import { delegateMemo } from "../src/memos.ts";
import { PostgresProjectReader } from "../src/projects.ts";
import {
  authzDbUrl,
  makeAuthzDb,
  seedCalendarEvent,
  seedCalendarList,
  seedChannel,
  seedDocument,
  seedJournalEntry,
  seedMemo,
  seedProject,
  seedTask,
  seedUser,
} from "./helpers/authz-db.mjs";

// Router-boundary authorization tests (): the domain contract tests pin the
// SQL scoping, but only the real route path proves the HTTP response — these
// drive createWorker against the real PostgresProjectReader on real Postgres.
//   unauthenticated            -> 401 unauthorized
//   outsider / nonexistent id  -> the same 404 body (no existence oracle)
//   member on owner-only write -> 403 forbidden code
const DB_READY = Boolean(authzDbUrl());

const issuer = "https://example.supabase.co/auth/v1";
const secret = "a-test-secret-with-enough-entropy";
const env = {
  FRONTEND_URLS: "http://localhost:3000",
  SUPABASE_URL: "https://example.supabase.co",
  SUPABASE_JWT_SECRET: secret,
};

async function tokenFor(sub) {
  return new SignJWT({ role: "authenticated" })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(sub)
    .setIssuer(issuer)
    .setAudience("authenticated")
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(new TextEncoder().encode(secret));
}

async function seededRouter(t) {
  const { client } = await makeAuthzDb();
  t.after(() => client.release());
  const owner = await seedUser(client, "owner");
  const member = await seedUser(client, "member");
  const outsider = await seedUser(client, "outsider");
  const subs = {};
  for (const [name, id] of Object.entries({ owner, member, outsider })) {
    const { rows } = await client.query("SELECT supabase_id::text AS sub FROM users WHERE id = $1::bigint", [id]);
    subs[name] = rows[0].sub;
  }
  const worker = createWorker(async (_env, session) => {
    const { rows } = await client.query("SELECT id::text FROM users WHERE supabase_id = $1::uuid", [session.subject]);
    return new PostgresProjectReader(client, rows[0].id);
  });
  const call = (method, path, bearer, body) =>
    worker.fetch(new Request(`https://worker.example${path}`, {
      method,
      headers: {
        ...(bearer ? { authorization: `Bearer ${bearer}` } : {}),
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    }), env);
  const get = (path, bearer) => call("GET", path, bearer);
  return { client, ids: { owner, member, outsider }, subs, call, get, tokenFor };
}

test("router: unauthenticated requests are 401 across resource routes", { skip: !DB_READY }, async (t) => {
  const { get } = await seededRouter(t);
  for (const path of [
    "/api/v1/projects/1",
    "/api/v1/tasks/1",
    "/api/v1/documents/1",
    "/api/v1/memos/1",
    "/api/v1/journal_entries/1",
    "/api/v1/notifications",
    "/api/v1/calendar",
  ]) {
    const response = await get(path, null);
    assert.equal(response.status, 401, `${path} should reject anonymous callers`);
    assert.equal((await response.json()).error.code, "unauthorized");
  }
});

test("router: outsider and nonexistent id return the same 404 response", { skip: !DB_READY }, async (t) => {
  const seeded = await seededRouter(t);
  const { client, ids, subs, call, get, tokenFor } = seeded;
  const projectId = await seedProject(client, ids.owner, "P");
  const taskId = await seedTask(client, ids.owner, { projectId });
  const docId = await seedDocument(client, ids.owner, { projectId });
  const memoId = await seedMemo(client, ids.owner);
  const listId = await seedCalendarList(client, ids.owner);
  const eventId = await seedCalendarEvent(client, ids.owner, listId);
  const journalId = await seedJournalEntry(client, ids.owner);
  const outsiderToken = await tokenFor(subs.outsider);
  const ownerToken = await tokenFor(subs.owner);

  // The owner's PATCH must succeed first — otherwise the 404 pair below would
  // prove a broken route rather than the authorization boundary. A single
  // calendar event has no GET endpoint, so PATCH is the implemented op here.
  const ownerPatch = await call("PATCH", `/api/v1/calendar/events/${eventId}`, ownerToken, {
    calendar_event: {
      calendar_list_id: listId,
      title: "owner edit",
      start_at: "2026-10-09T09:00:00Z",
      end_at: "2026-10-09T10:00:00Z",
    },
  });
  assert.equal(ownerPatch.status, 200, "owner PATCH must succeed before the denial comparison");

  // [method, existing path, missing-id path, existing id, missing id, body]
  const cases = [
    ["GET", `/api/v1/projects/${projectId}`, "/api/v1/projects/99999999", projectId, "99999999", undefined],
    ["GET", `/api/v1/tasks/${taskId}`, "/api/v1/tasks/99999999", taskId, "99999999", undefined],
    ["GET", `/api/v1/documents/${docId}`, "/api/v1/documents/99999999", docId, "99999999", undefined],
    ["GET", `/api/v1/memos/${memoId}`, "/api/v1/memos/99999999", memoId, "99999999", undefined],
    ["GET", `/api/v1/journal_entries/${journalId}`, "/api/v1/journal_entries/99999999", journalId, "99999999", undefined],
    ["PATCH", `/api/v1/calendar/events/${eventId}`, "/api/v1/calendar/events/99999999", eventId, "99999999",
      { calendar_event: { title: "hijack" } }],
  ];
  for (const [method, existing, missing, existingId, missingId, body] of cases) {
    const deniedResponse = await call(method, existing, outsiderToken, body);
    const missingResponse = await call(method, missing, outsiderToken, body);
    assert.equal(deniedResponse.status, 404, `${method} ${existing}: outsider should get 404`);
    assert.equal(missingResponse.status, 404, `${method} ${missing}: missing id should get 404`);
    // No existence oracle: the whole error body must be identical once the
    // echoed requested id is normalized to a placeholder — a message that
    // differs anywhere else (e.g. "access denied" vs "does not exist") fails.
    const normalize = (payload, id) =>
      JSON.parse(JSON.stringify(payload).replaceAll(`'id'=${id}`, "'id'=<requested>"));
    assert.deepEqual(
      normalize(await deniedResponse.json(), existingId),
      normalize(await missingResponse.json(), missingId),
      `${method} ${existing}: denied and missing responses must match apart from the echoed id`,
    );
  }
});

test("project timeline: member deadline PATCH omits private memo and task details over HTTP", { skip: !DB_READY }, async t => {
  const { client, ids, subs, call, get, tokenFor } = await seededRouter(t);
  const projectId = await seedProject(client, ids.owner, "Shared", { memberIds: [ids.member] });
  const memoId = await seedMemo(client, ids.owner, { projectId, text: "private-memo-marker" });
  const { task } = await delegateMemo(client, ids.owner, memoId);
  const path = `/api/v1/tasks/${task.id}`;
  const member = await tokenFor(subs.member);
  assert.equal((await get(`/api/v1/memos/${memoId}`, member)).status, 404);

  // An ordinary detail edit still returns the full task to its owner.
  const edit = await call("PATCH", path, await tokenFor(subs.owner), {
    task: { title: "Shared deadline", description: "description-marker" },
  });
  assert.equal(edit.status, 200);
  const { task: detail } = await edit.json();
  assert.equal(detail.source_memo_text, "private-memo-marker");
  assert.equal(detail.source_memo.memo_text, "private-memo-marker");
  assert.equal(detail.description, "description-marker");

  for (const deadline of ["2027-01-02T03:04:05.123Z", null]) {
    const response = await call("PATCH", path, member, {
      task: { expected_project_id: projectId, scheduled_at: deadline ?? "" },
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      task: { id: task.id, project_id: projectId, scheduled_at: deadline },
    });

    const reload = await get("/api/v1/projects/timeline", member);
    assert.equal(reload.status, 200);
    const timeline = await reload.json();
    assert.equal(timeline.tasks.find(row => row.id === task.id).scheduled_at, deadline);
    assert.doesNotMatch(JSON.stringify(timeline), /private-memo-marker|description-marker|source_memo|description/);
  }
});

test("router: member reaches 403 on owner-only project update but 404 on delete", { skip: !DB_READY }, async (t) => {
  const { client, ids, subs, call, get, tokenFor } = await seededRouter(t);
  const projectId = await seedProject(client, ids.owner, "P", { memberIds: [ids.member] });
  const memberToken = await tokenFor(subs.member);

  const readResponse = await get(`/api/v1/projects/${projectId}`, memberToken);
  assert.equal(readResponse.status, 200);

  const patchResponse = await call("PATCH", `/api/v1/projects/${projectId}`, memberToken, { project: { name: "hijack" } });
  assert.equal(patchResponse.status, 403);
  assert.equal((await patchResponse.json()).error.code, "project_forbidden");

  const deleteResponse = await call("DELETE", `/api/v1/projects/${projectId}`, memberToken);
  assert.equal(deleteResponse.status, 404);
});

test("router: channel member sees the channel but gets 403 on owner-only member add", { skip: !DB_READY }, async (t) => {
  const { client, ids, subs, call, tokenFor } = await seededRouter(t);
  const { slug } = await seedChannel(client, ids.owner, { memberIds: [ids.member] });
  const memberToken = await tokenFor(subs.member);

  const readResponse = await call("GET", `/api/v1/channels/${slug}`, memberToken);
  assert.equal(readResponse.status, 200);

  const outsiderName = await client.query("SELECT username FROM users WHERE id = $1::bigint", [ids.outsider]);
  const writeResponse = await call("POST", `/api/v1/channels/${slug}/members`, memberToken, { username: outsiderName.rows[0].username });
  assert.equal(writeResponse.status, 403);
});

test("calendar sharing: real writer preserves hidden labels and the capacity response", { skip: !DB_READY }, async t => {
  const { client, ids, subs } = await seededRouter(t);
  const id = await seedCalendarList(client, ids.owner);
  const app = createWorker();
  const call = async (who, method, path) => app.fetch(new Request("https://worker.example/api/v1/" + path, {
    method, headers: { authorization: "Bearer " + await tokenFor(subs[who]) },
  }), { ...env, HYPERDRIVE_WRITER: { connectionString: authzDbUrl() } });
  const path = "calendar/lists/" + id;
  const link = await call("owner", "POST", path + "/invite");
  assert.equal(link.status, 201);
  const { invite } = await link.json();
  const join = "calendar-list-invites/" + invite.token + "/join";
  assert.equal((await call("member", "POST", join)).status, 200);
  const rejected = await call("outsider", "POST", join);
  assert.equal(rejected.status, 409);
  assert.equal((await rejected.json()).error.message, "無料で共有できるのは2人までです");
  for (const who of ["member", "outsider"]) {
    assert.equal((await call(who, "GET", path + "/invite")).status, 404);
    assert.equal((await call(who, "DELETE", path)).status, 404);
  }
  await call("owner", "DELETE", path + "/invite");
  const stale = await call("member", "POST", join);
  assert.equal(stale.status, 404);
  assert.ok(!(await stale.text()).includes(invite.token));
});

test("calendar memos hide both targets from anonymous and unrelated callers", { skip: !DB_READY }, async t => {
  const { client, ids, subs, call } = await seededRouter(t);
  const list = await seedCalendarList(client, ids.owner);
  const event = await seedCalendarEvent(client, ids.owner, list);
  const owner = await tokenFor(subs.owner);
  const outsider = await tokenFor(subs.outsider);
  for (const target of [`lists/${list}`, `events/${event}`]) {
    const path = `/api/v1/calendar/${target}/memos`;
    const body = { memo: { memo_text: "fixture" } };
    for (const method of ["GET", "POST"]) {
      const input = method === "POST" ? body : undefined;
      const missing = await call(method, path.replace(/\d+\/memos$/, "999999999/memos"), owner, input);
      assert.equal(missing.status, 404);
      const expected = await missing.json();
      for (const token of [undefined, outsider]) {
        const response = await call(method, path, token, input);
        assert.equal(response.status, 404);
        assert.deepEqual(await response.json(), expected);
      }
    }
    assert.equal((await call("POST", path, owner, { memo: { ...body.memo, project_id: list } })).status, 422);
    assert.equal((await call("POST", path, owner, body)).status, 201);
    const response = await call("GET", path, owner);
    assert.match(response.headers.get("cache-control"), /no-store/);
    assert.equal((await response.json()).memos.length, 1);
  }
});

test("memo search only returns the caller's stored memos even when shared", { skip: !DB_READY }, async t => {
  const { client, ids, subs, call, get } = await seededRouter(t);
  const id = await seedMemo(client, ids.owner, { text: "private search fixture", sharedWith: [ids.member] });
  const path = "/api/v1/memos/search";
  const body = { q: "search fixture" };
  assert.equal((await call("POST", path, null, body)).status, 401);
  const recipient = await tokenFor(subs.member);
  const legacy = await get("/api/v1/memos", recipient);
  assert.ok((await legacy.json()).memos.some(memo => memo.id === id));
  for (const who of ["owner", "member", "outsider"]) {
    const response = await call("POST", path, await tokenFor(subs[who]), body);
    assert.equal(response.status, 200);
    assert.match(response.headers.get("cache-control"), /private.*no-store/);
    assert.deepEqual((await response.json()).memos.map(memo => memo.id), who === "owner" ? [id] : []);
  }
});
