import assert from "node:assert/strict";
import test from "node:test";
import {
  deleteNotification, markAllNotificationsRead, NotificationNotFoundError,
  queryNotifications, updateNotificationReadState,
} from "../src/notifications.ts";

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

test("notifications return empty without reading rows when the user disabled them", async () => {
  const client = clientWith([[{ notifications_enabled: false }]]);
  assert.deepEqual(await queryNotifications(client, "7"), { notifications: [] });
  assert.equal(client.calls.length, 1);
  assert.deepEqual(client.calls[0].values, ["7"]);
});

test("notifications are owner-scoped, newest-first, limited, and Rails-serialized", async () => {
  const createdAt = new Date("2026-09-17T12:00:00Z");
  const client = clientWith([
    [{ notifications_enabled: true }],
    [{ id: 9, kind: "journal_reminder", title: "振り返り", body: "本文", created_at: createdAt, is_read: false, cta: {} }],
  ]);

  const payload = await queryNotifications(client, "7");

  assert.deepEqual(client.calls[1].values, ["7"]);
  assert.match(client.calls[1].text, /WHERE user_id = \$1::bigint/);
  assert.match(client.calls[1].text, /ORDER BY created_at DESC LIMIT 50/);
  assert.deepEqual(payload, { notifications: [{ id: "9", kind: "journal_reminder", title: "振り返り", body: "本文", created_at: "2026-09-17T12:00:00Z", is_read: false, cta: null }] });
});

test("notification read state update is owner-scoped and returns the Rails envelope", async () => {
  const client = clientWith([[{
    id: 9, kind: "system", title: "通知", body: "本文", created_at: new Date("2026-09-17T12:00:00Z"), is_read: true, cta: { href: "/" },
  }]]);

  const payload = await updateNotificationReadState(client, "7", "9", true);

  assert.match(client.calls[0].text, /UPDATE notifications/);
  assert.match(client.calls[0].text, /WHERE id = \$1::bigint AND user_id = \$2::bigint/);
  assert.match(client.calls[0].text, /SET is_read = \$3::boolean, updated_at = CURRENT_TIMESTAMP/);
  assert.deepEqual(client.calls[0].values, ["9", "7", true]);
  assert.equal(payload.notification.is_read, true);
});

test("notification update and delete hide missing or foreign records behind the same 404", async () => {
  await assert.rejects(
    updateNotificationReadState(clientWith([[]]), "7", "9", false),
    NotificationNotFoundError,
  );
  await assert.rejects(deleteNotification(clientWith([[]]), "7", "9"), NotificationNotFoundError);
});

test("mark all read and delete mutate only the current user's notifications", async () => {
  const markClient = clientWith([[]]);
  await markAllNotificationsRead(markClient, "7");
  assert.match(markClient.calls[0].text, /UPDATE notifications/);
  assert.match(markClient.calls[0].text, /WHERE user_id = \$1::bigint AND is_read = FALSE/);
  assert.deepEqual(markClient.calls[0].values, ["7"]);

  const deleteClient = clientWith([[{ id: "9" }]]);
  await deleteNotification(deleteClient, "7", "9");
  assert.match(deleteClient.calls[0].text, /DELETE FROM notifications/);
  assert.match(deleteClient.calls[0].text, /WHERE id = \$1::bigint AND user_id = \$2::bigint/);
  assert.deepEqual(deleteClient.calls[0].values, ["9", "7"]);
});
