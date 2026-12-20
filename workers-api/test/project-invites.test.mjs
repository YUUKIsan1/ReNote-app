import assert from "node:assert/strict";
import test from "node:test";
import {
  createProjectInvite, deleteProjectInvite, generateProjectInviteToken, getProjectInvite,
  getProjectInvitePreview, joinProjectInvite, ProjectInviteForbiddenError, ProjectInviteNotFoundError,
} from "../src/project-invites.ts";
import { ProjectNotFoundError } from "../src/projects.ts";

function inviteClient({
  project = { id: "3", user_id: "7" },
  invite,
  preview,
  joinProject,
  member = false,
  insertError,
} = {}) {
  const calls = [];
  return {
    calls,
    async query(text, values) {
      calls.push({ text, values });
      if (text === "BEGIN" || text === "COMMIT" || text === "ROLLBACK") return { rows: [] };
      if (text.includes("FROM projects p") && text.includes("LIMIT 1")) {
        return { rows: project ? [project] : [] };
      }
      if (text.includes("FROM project_invites") && text.includes("ORDER BY created_at DESC")) {
        return { rows: invite ? [invite] : [] };
      }
      if (text.includes("INSERT INTO project_invites")) {
        if (insertError) {
          const error = insertError;
          insertError = undefined;
          throw error;
        }
        return { rows: [{ token: values[2], created_at: new Date("2026-09-12T00:00:00Z") }] };
      }
      if (text.includes("DELETE FROM project_invites")) return { rows: [] };
      if (text.includes("FROM project_invites i") && text.includes("JOIN users")) {
        return { rows: preview ? [preview] : [] };
      }
      if (text.includes("FROM project_invites i") && text.includes("FOR UPDATE OF p")) {
        return { rows: joinProject ? [joinProject] : [] };
      }
      if (text.includes("FROM project_memberships WHERE project_id")) {
        return { rows: [{ member }] };
      }
      if (text.includes("INSERT INTO project_memberships")) return { rows: [] };
      return { rows: [] };
    },
  };
}

test("project invite show returns the latest token or null for the owner", async () => {
  const missing = inviteClient();
  assert.deepEqual(await getProjectInvite(missing, "7", "3"), { invite: null });

  const existing = inviteClient({
    invite: { token: "inviteTokenValue12345678901", created_at: new Date("2026-09-12T00:00:00Z") },
  });
  assert.deepEqual(await getProjectInvite(existing, "7", "3"), {
    invite: { token: "inviteTokenValue12345678901", created_at: "2026-09-12T00:00:00Z" },
  });
});

test("project invite create reuses the active link and issues a base58 token when none exists", async () => {
  const existing = inviteClient({
    invite: { token: "existingTokenValue1234567890", created_at: new Date("2026-09-12T01:00:00Z") },
  });
  const reused = await createProjectInvite(existing, "7", "3");
  assert.equal(reused.invite.token, "existingTokenValue1234567890");
  assert.equal(existing.calls.some((call) => call.text.includes("INSERT INTO project_invites")), false);
  assert.equal(existing.calls[0].text, "BEGIN");
  assert.equal(existing.calls.at(-1).text, "COMMIT");

  const created = inviteClient();
  const issued = await createProjectInvite(created, "7", "3");
  const insert = created.calls.find((call) => call.text.includes("INSERT INTO project_invites"));
  assert.match(insert.values[2], /^[1-9A-HJ-NP-Za-km-z]{24}$/);
  assert.equal(issued.invite.token, insert.values[2]);
  assert.deepEqual(insert.values.slice(0, 2), ["3", "7"]);
});

test("project invite create retries a unique token collision then succeeds", async () => {
  const client = inviteClient({ insertError: { code: "23505" } });
  const issued = await createProjectInvite(client, "7", "3");
  const inserts = client.calls.filter((call) => call.text.includes("INSERT INTO project_invites"));
  assert.equal(inserts.length, 2);
  assert.notEqual(inserts[0].values[2], inserts[1].values[2]);
  assert.equal(issued.invite.token, inserts[1].values[2]);
});

test("project invite management rejects members, missing projects, and malformed ids", async () => {
  const member = inviteClient({ project: { id: "3", user_id: "8" } });
  await assert.rejects(createProjectInvite(member, "7", "3"), ProjectInviteForbiddenError);
  assert.equal(member.calls.some((call) => call.text.includes("INSERT INTO project_invites")), false);
  assert.equal(member.calls.at(-1).text, "ROLLBACK");

  const missing = inviteClient({ project: null });
  await assert.rejects(deleteProjectInvite(missing, "7", "3"), ProjectNotFoundError);
  assert.equal(missing.calls.some((call) => call.text.includes("DELETE FROM project_invites")), false);

  const invalid = inviteClient();
  await assert.rejects(getProjectInvite(invalid, "7", "invalid"), ProjectNotFoundError);
  assert.equal(invalid.calls.length, 0);
});

test("project invite destroy deletes every token for the owned project", async () => {
  const client = inviteClient();
  await deleteProjectInvite(client, "7", "3");
  assert.deepEqual(client.calls.map((call) => call.text.replace(/\s+/g, " ").trim()), [
    "BEGIN",
    "SELECT p.id::text, p.user_id::text FROM projects p WHERE p.id = $2::bigint AND ( p.user_id = $1::bigint OR EXISTS ( SELECT 1 FROM project_memberships pm WHERE pm.project_id = p.id AND pm.user_id = $1::bigint ) ) LIMIT 1 FOR UPDATE OF p",
    "DELETE FROM project_invites WHERE project_id = $1::bigint",
    "COMMIT",
  ]);
  assert.deepEqual(client.calls[2].values, ["3"]);
});

test("project invite preview is public and 404s an unknown token", async () => {
  const client = inviteClient({
    preview: {
      token: "publicTokenValue123456789012",
      project_id: "3",
      project_name: "Launch plan",
      project_description: "公開前",
      owner_name: "オーナー",
    },
  });
  assert.deepEqual(await getProjectInvitePreview(client, "publicTokenValue123456789012"), {
    invite: {
      token: "publicTokenValue123456789012",
      project: { id: "3", name: "Launch plan", description: "公開前", owner_name: "オーナー" },
    },
  });

  const missing = inviteClient();
  await assert.rejects(
    getProjectInvitePreview(missing, "missing-token"),
    (error) => error instanceof ProjectInviteNotFoundError
      && error.message === `Couldn't find ProjectInvite with [WHERE "project_invites"."token" = 'missing-token']`,
  );
});

test("project invite join is idempotent and does not insert a membership for the owner", async () => {
  const memberJoin = inviteClient({
    joinProject: { project_id: "3", project_name: "Launch plan", owner_id: "7" },
  });
  const first = await joinProjectInvite(memberJoin, "9", "joinTokenValue1234567890123");
  assert.deepEqual(first, { project: { id: "3", name: "Launch plan" }, already_member: false });
  assert.equal(memberJoin.calls.some((call) => call.text.includes("INSERT INTO project_memberships")), true);

  const second = inviteClient({
    joinProject: { project_id: "3", project_name: "Launch plan", owner_id: "7" },
    member: true,
  });
  assert.equal((await joinProjectInvite(second, "9", "joinTokenValue1234567890123")).already_member, true);

  const owner = inviteClient({
    joinProject: { project_id: "3", project_name: "Launch plan", owner_id: "7" },
  });
  assert.equal((await joinProjectInvite(owner, "7", "joinTokenValue1234567890123")).already_member, true);
  assert.equal(owner.calls.some((call) => call.text.includes("INSERT INTO project_memberships")), false);
});

test("project invite join 404s an unknown token before writing memberships", async () => {
  const client = inviteClient();
  await assert.rejects(joinProjectInvite(client, "9", "missing-token"), ProjectInviteNotFoundError);
  assert.equal(client.calls.some((call) => call.text.includes("INSERT INTO project_memberships")), false);
  assert.equal(client.calls.at(-1).text, "ROLLBACK");
});

test("generated invite tokens stay on the Rails base58 alphabet", () => {
  const token = generateProjectInviteToken();
  assert.match(token, /^[1-9A-HJ-NP-Za-km-z]{24}$/);
  assert.notEqual(token, generateProjectInviteToken());
});
