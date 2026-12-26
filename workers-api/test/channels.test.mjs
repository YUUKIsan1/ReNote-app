import assert from "node:assert/strict";
import test from "node:test";
import { ChannelMemberNotFoundError, ChannelNotFoundError, ChannelOrderError, ChannelOwnerRequiredError, ChannelValidationError, addChannelMember, createChannel, deleteChannel, queryChannel, queryChannelMembers, queryChannelMemos, queryChannels, removeChannelMember, reorderChannels, updateChannel } from "../src/channels.ts";

function clientWith(rows) {
  const calls = [];
  return { calls, async query(text, values) { calls.push({ text, values }); return { rows: rows.shift() ?? [] }; } };
}

const channel = {
  id: 2, name: "Focus", slug: "focus", description: "Together", color: "indigo", pinned: true, position: 1,
  user_id: 7, created_at: new Date("2026-09-18T00:00:00Z"), updated_at: new Date("2026-09-18T01:00:00Z"),
  username: "demo_user", public_id: "rn_abcdefghij", display_name: "Demo", memo_count: 3, member_count: 2,
};

test("channel index is membership-scoped, ordered, and optionally pinned", async () => {
  const client = clientWith([[channel]]);
  const payload = await queryChannels(client, "7", true);
  assert.deepEqual(client.calls[0].values, ["7", true]);
  assert.match(client.calls[0].text, /access_cm\.user_id = \$1::bigint/);
  assert.match(client.calls[0].text, /mc\.source IN \('user', 'ai_approved'\)/);
  assert.match(client.calls[0].text, /ORDER BY c\.position, c\.created_at/);
  assert.equal(payload.data[0].current_user_role, "owner");
  assert.equal(payload.data[0].memo_count, 3);
});

test("channel show returns member role and hides inaccessible slugs as not found", async () => {
  const memberClient = clientWith([[{ ...channel, user_id: 8 }]]);
  assert.equal((await queryChannel(memberClient, "7", "focus")).data.current_user_role, "member");
  await assert.rejects(queryChannel(clientWith([[]]), "7", "private"), ChannelNotFoundError);
});

test("channel memos exclude suggestions and hide private details from channel-only members", async () => {
  const memo = {
    id: 9, memo_text: "Memo", status: "suggested", created_at: new Date("2026-09-18T02:00:00Z"),
    ai_suggestion: { secret: true }, project_name: "Private", user_id: 8, username: "owner",
    public_id: "rn_owner0000", display_name: "Owner", personally_visible: false, total: 1,
  };
  const client = clientWith([[{ ...channel, user_id: 8 }], [{ total: 1 }], [memo]]);
  const payload = await queryChannelMemos(client, "7", "focus", { page: 2, perPage: 10 });
  assert.match(client.calls[1].text, /source IN \('user', 'ai_approved'\)/);
  assert.match(client.calls[2].text, /mc\.source IN \('user', 'ai_approved'\)/);
  assert.deepEqual(client.calls[2].values, ["7", 2, 10, 10]);
  assert.equal(payload.data[0].project_name, null);
  assert.equal(payload.data[0].ai_suggestion, null);
  assert.equal(payload.data[0].can_comment, false);
  assert.deepEqual(payload.data[0].channels, [{ id: 2, name: "Focus", slug: "focus", color: "indigo" }]);
  assert.deepEqual(payload.meta, { total: 1, page: 2, per_page: 10 });
});

test("channel creation generates a distinct slug and owner membership atomically", async () => {
  const client = clientWith([[], [], [{ position: 3 }], [{ exists: 1 }], [], [{ id: 12 }], [], [channel], []]);
  const payload = await createChannel(client, "7", { name: " Focus ", color: "indigo" });
  assert.equal(payload.data.id, 2);
  assert.deepEqual(client.calls.map(({ text }) => text.trim().split(/\s+/).slice(0, 3).join(" ")), [
    "BEGIN", "SELECT id FROM", "SELECT COALESCE(MAX(position), 0)::int", "SELECT 1 FROM", "SELECT 1 FROM",
    "INSERT INTO channels", "INSERT INTO channel_memberships", "SELECT c.id, c.name,", "COMMIT",
  ]);
  assert.equal(client.calls[5].values[2], "focus-2");
});

test("channel updates are owner scoped and reject invalid values", async () => {
  const client = clientWith([[{ id: 2 }], [], [channel]]);
  await updateChannel(client, "7", "focus", { name: "New", position: 0 });
  assert.match(client.calls[1].text, /name = \$3, position = \$4/);
  await assert.rejects(updateChannel(clientWith([]), "7", "focus", { color: "black" }), ChannelValidationError);
});

test("channel reorder rejects joined channels and commits owned order", async () => {
  await assert.rejects(reorderChannels(clientWith([[{ slug: "owned" }]]), "7", ["owned", "joined"]), ChannelOrderError);
  const client = clientWith([[{ slug: "second" }, { slug: "first" }], [], [], [], [], []]);
  await reorderChannels(client, "7", ["second", "first"]);
  assert.deepEqual(client.calls[2].values, ["7", "second", 0]);
  assert.deepEqual(client.calls[3].values, ["7", "first", 1]);
});

test("channel deletion clears every dependent before the owned channel", async () => {
  const client = clientWith([[{ id: 2 }], [], [], [], [], [], [], [], []]);
  await deleteChannel(client, "7", "focus");
  assert.deepEqual(client.calls.slice(2, 8).map(({ text }) => text.trim().split(/\s+/).slice(0, 3).join(" ")), [
    "UPDATE focus_sessions SET", "DELETE FROM channel_invites", "DELETE FROM channel_suggestion_rejections",
    "DELETE FROM memo_channels", "DELETE FROM channel_memberships", "DELETE FROM channels",
  ]);
});

test("channel member list is accessible to members and ordered by join time", async () => {
  const membership = { id: 4, role: "member", user_id: 8, username: "member", public_id: "rn_member000", display_name: "Member" };
  const client = clientWith([[{ ...channel, user_id: 9 }], [membership]]);
  const payload = await queryChannelMembers(client, "8", "focus");
  assert.match(client.calls[1].text, /ORDER BY cm\.created_at/);
  assert.equal(payload.data[0].user.id, "8");
});

test("channel member add resolves public id first and preserves an existing role", async () => {
  const membership = { id: 4, role: "owner", user_id: 8, username: "owner", public_id: "rn_owner0000", display_name: "Owner" };
  const client = clientWith([[{ id: 2 }], [{ id: 8 }], [], [{ id: 4 }], [membership]]);
  const payload = await addChannelMember(client, "7", "focus", { publicId: "RN_OWNER0000", username: "ignored" });
  assert.deepEqual(client.calls[1].values, ["rn_owner0000"]);
  assert.equal(payload.data.role, "owner");
});

test("channel member removal rejects the owner and scopes missing users to the channel", async () => {
  await assert.rejects(removeChannelMember(clientWith([[{ id: 2 }], [{ id: 4, role: "owner" }]]), "7", "focus", "7"), ChannelOwnerRequiredError);
  await assert.rejects(removeChannelMember(clientWith([[{ id: 2 }], []]), "7", "focus", "8"), ChannelMemberNotFoundError);
  const client = clientWith([[{ id: 2 }], [{ id: 5, role: "member" }], []]);
  await removeChannelMember(client, "7", "focus", "8");
  assert.deepEqual(client.calls[2].values, [5]);
});

test("a missing username or public id cannot create a channel membership", async () => {
  for (const input of [{ username: "missing" }, { publicId: "rn_missing000" }]) {
    const client = clientWith([[{ id: 2 }], []]);
    await assert.rejects(addChannelMember(client, "7", "focus", input), ChannelMemberNotFoundError);
    assert.equal(client.calls.length, 2);
    assert.match(client.calls[1].text, /SELECT id FROM users WHERE/);
  }
});
