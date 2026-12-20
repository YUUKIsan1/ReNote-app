import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  ChannelInviteForbiddenError, ChannelInviteNotFoundError, createChannelInvite,
  deleteChannelInvite, generateChannelInviteToken, getChannelInvite, getChannelInvitePreview, joinChannelInvite,
} from "../src/channel-invites.ts";

function inviteClient({ channel = { id: "4", user_id: "7" }, invite, preview, joining, inserted = true, insertError } = {}) {
  const calls = [];
  return { calls, async query(text, values) {
    calls.push({ text, values });
    if (["BEGIN", "COMMIT", "ROLLBACK"].includes(text)) return { rows: [] };
    if (text.includes("FROM channels c") && text.includes("c.slug")) return { rows: channel ? [channel] : [] };
    if (text.includes("FROM channel_invites") && text.includes("ORDER BY created_at")) return { rows: invite ? [invite] : [] };
    if (text.includes("INSERT INTO channel_invites")) {
      if (insertError) { const error = insertError; insertError = undefined; throw error; }
      return { rows: [{ token: values[2], created_at: new Date("2026-09-18T00:00:00Z") }] };
    }
    if (text.includes("DELETE FROM channel_invites")) return { rows: [] };
    if (text.includes("JOIN users u")) return { rows: preview ? [preview] : [] };
    if (text.includes("FROM channel_invites i") && text.includes("FOR UPDATE OF c")) return { rows: joining ? [joining] : [] };
    if (text.includes("INSERT INTO channel_memberships")) return { rows: inserted ? [{ id: 9 }] : [] };
    return { rows: [] };
  } };
}

test("channel invite management is owner-only and reuses the latest token", async () => {
  const existing = { token: "existingChannelToken12345", created_at: new Date("2026-09-18T00:00:00Z") };
  assert.deepEqual(await getChannelInvite(inviteClient({ invite: existing }), "7", "focus"), {
    invite: { token: existing.token, created_at: "2026-09-18T00:00:00Z" },
  });
  const member = inviteClient({ channel: { id: "4", user_id: "8" } });
  await assert.rejects(createChannelInvite(member, "7", "focus"), ChannelInviteForbiddenError);
  assert.equal(member.calls.at(-1).text, "ROLLBACK");
  assert.equal(member.calls.some((call) => call.text.includes("INSERT INTO channel_invites")), false);
});

test("channel invite create issues a base58 token, retries collisions, and delete revokes all links", async () => {
  const client = inviteClient({ insertError: { code: "23505" } });
  const created = await createChannelInvite(client, "7", "focus");
  const inserts = client.calls.filter((call) => call.text.includes("INSERT INTO channel_invites"));
  assert.equal(inserts.length, 2);
  assert.match(created.invite.token, /^[1-9A-HJ-NP-Za-km-z]{24}$/);
  assert.notEqual(inserts[0].values[2], inserts[1].values[2]);

  const revoked = inviteClient();
  await deleteChannelInvite(revoked, "7", "focus");
  assert.deepEqual(revoked.calls.find((call) => call.text.includes("DELETE FROM channel_invites")).values, ["4"]);
  assert.match(generateChannelInviteToken(), /^[1-9A-HJ-NP-Za-km-z]{24}$/);
});

test("channel invite preview is public, minimal, and 404s unknown tokens", async () => {
  const client = inviteClient({ preview: {
    token: "publicChannelToken123456", slug: "focus", name: "Focus", description: "Work", owner_name: "Owner",
  } });
  assert.deepEqual(await getChannelInvitePreview(client, "publicChannelToken123456"), {
    invite: { token: "publicChannelToken123456", channel: { slug: "focus", name: "Focus", description: "Work", owner_name: "Owner" } },
  });
  await assert.rejects(getChannelInvitePreview(inviteClient(), "missing"), ChannelInviteNotFoundError);
});

test("Hyperdrive wrappers rethrow Channel invite domain errors instead of mapping them to 503", async () => {
  const source = await readFile(new URL("../src/projects.ts", import.meta.url), "utf8");
  const slice = (name) => {
    const start = source.indexOf(`export async function ${name}`);
    const rest = source.slice(start);
    const next = rest.indexOf("\nexport async function", 1);
    return next === -1 ? rest : rest.slice(0, next);
  };
  assert.match(slice("withProjectReader"), /ChannelInviteNotFoundError/);
  assert.match(slice("withProjectWriter"), /ChannelInviteForbiddenError/);
  assert.match(slice("withProjectWriter"), /ChannelInviteNotFoundError/);
  assert.match(slice("withAnonymousProjectReader"), /ChannelInviteNotFoundError/);
});

test("channel invite join is idempotent and unknown tokens cannot create memberships", async () => {
  const joining = { channel_id: "4", slug: "focus", name: "Focus" };
  assert.deepEqual(await joinChannelInvite(inviteClient({ joining }), "9", "token"), {
    channel: { slug: "focus", name: "Focus" }, already_member: false,
  });
  assert.equal((await joinChannelInvite(inviteClient({ joining, inserted: false }), "9", "token")).already_member, true);
  const missing = inviteClient();
  await assert.rejects(joinChannelInvite(missing, "9", "missing"), ChannelInviteNotFoundError);
  assert.equal(missing.calls.some((call) => call.text.includes("INSERT INTO channel_memberships")), false);
  assert.equal(missing.calls.at(-1).text, "ROLLBACK");
});
