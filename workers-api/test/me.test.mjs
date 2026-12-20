import assert from "node:assert/strict";
import test from "node:test";
import {
  calendarDateKey,
  calendarDayStartUtc,
  MeValidationError,
  queryMeFull,
  RAILS_CALENDAR_TIME_ZONE,
  shiftCalendarDate,
  tokyoDateSql,
  updateMeProfile,
} from "../src/me.ts";

const USER_ROW = {
  id: 7, email: "ren@example.com", display_name: "Ren", bio: "", username: "renote",
  public_id: "abc12345", avatar_url: null, social_links: {},
  notifications_enabled: true, pilot_statement: "", created_at: new Date("2026-01-01T00:00:00Z"),
};

function emptyMeClient(overrides = {}) {
  const calls = [];
  return {
    calls,
    async query(text, values) {
      calls.push({ text, values });
      if (overrides.query) {
        const override = overrides.query(text, values);
        if (override !== undefined) return override;
      }
      if (text.includes("FROM users")) return { rows: [USER_ROW] };
      if (text.includes("UNION") || text.includes("GROUP BY 1") || text.includes("revision_count")) {
        return { rows: [] };
      }
      if (text.includes("COUNT(*)")) return { rows: [{ count: 0 }] };
      return { rows: [] };
    },
  };
}

test("calendar dates follow Rails Tokyo, not UTC", () => {
  assert.equal(RAILS_CALENDAR_TIME_ZONE, "Asia/Tokyo");
  // 2026-09-10 15:30 UTC = 2026-09-11 00:30 JST
  assert.equal(calendarDateKey(new Date("2026-09-10T15:30:00.000Z")), "2026-09-11");
  // 2026-09-10 14:59:59 UTC = 2026-09-10 23:59:59 JST
  assert.equal(calendarDateKey(new Date("2026-09-10T14:59:59.000Z")), "2026-09-10");
  assert.equal(calendarDayStartUtc("2026-09-11").toISOString(), "2026-09-10T15:00:00.000Z");
  assert.equal(shiftCalendarDate("2026-09-11", -1), "2026-09-10");
  assert.match(tokyoDateSql("approved_at"), /AT TIME ZONE 'Asia\/Tokyo'/);
});

test("streak counts Tokyo today when UTC is still yesterday", async () => {
  const now = new Date("2026-09-10T15:30:00.000Z"); // Tokyo 2026-09-11 00:30
  const client = emptyMeClient({
    query(text) {
      if (text.includes("UNION")) {
        assert.match(text, /AT TIME ZONE 'Asia\/Tokyo'/);
        return { rows: [{ day: "2026-09-11" }] };
      }
    },
  });

  const payload = await queryMeFull(client, "7", "30d", now);
  assert.equal(payload.streak, 1);
});

test("streak does not count a UTC date that is still yesterday in Tokyo", async () => {
  const now = new Date("2026-09-10T14:30:00.000Z"); // Tokyo 2026-09-10 23:30
  const client = emptyMeClient({
    query(text) {
      if (text.includes("UNION")) return { rows: [{ day: "2026-09-11" }] };
    },
  });

  const payload = await queryMeFull(client, "7", "30d", now);
  assert.equal(payload.streak, 0);
});

test("heatmap cells and grouping use Tokyo calendar days across the UTC boundary", async () => {
  const now = new Date("2026-09-10T15:30:00.000Z"); // Tokyo 2026-09-11
  const client = emptyMeClient({
    query(text, values) {
      if (text.includes("GROUP BY 1") && text.includes("approved_at")) {
        assert.match(text, /AT TIME ZONE 'Asia\/Tokyo'/);
        assert.equal(values[1], "2025-09-05T15:00:00.000Z"); // Tokyo midnight of today-370
        return { rows: [{ day: "2026-09-11", count: 2 }] };
      }
    },
  });

  const payload = await queryMeFull(client, "7", "30d", now);
  assert.equal(payload.heatmap.length, 371);
  assert.equal(payload.heatmap[0].date, "2025-09-06");
  assert.equal(payload.heatmap.at(-1).date, "2026-09-11");
  assert.equal(payload.heatmap.at(-1).judgment_count, 2);
  assert.notEqual(payload.heatmap.at(-1).date, "2026-09-10");
});

test("Me update preserves omitted fields, normalizes username, and commits the profile", async () => {
  const client = emptyMeClient({
    query(text) {
      if (text.includes("LOWER(username)")) return { rows: [] };
      if (text.startsWith("UPDATE users")) return { rows: [{ ...USER_ROW, display_name: "New name", username: "new_name" }] };
    },
  });

  const payload = await updateMeProfile(client, "7", { user: { display_name: "New name", username: "New Name" } });
  const update = client.calls.find(({ text }) => text.startsWith("UPDATE users"));
  assert.equal(update.values[1], "New name");
  assert.equal(update.values[2], "new_name");
  assert.equal(update.values[3], USER_ROW.bio);
  assert.equal(payload.user.username, "new_name");
  assert.equal(client.calls.some(({ text }) => text === "COMMIT"), true);
});

test("Me update rejects invalid profile text and public URLs before commit", async () => {
  const client = emptyMeClient();
  await assert.rejects(
    updateMeProfile(client, "7", { user: { bio: "x".repeat(241), avatar_url: "javascript:bad" } }),
    MeValidationError,
  );
  assert.equal(client.calls.some(({ text }) => text === "ROLLBACK"), true);
  assert.equal(client.calls.some(({ text }) => text === "COMMIT"), false);
});
