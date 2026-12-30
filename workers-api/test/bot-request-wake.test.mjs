import assert from "node:assert/strict";
import test from "node:test";
import { notifySavedBotRequest } from "../src/bot-request-wake.ts";
import { wakeMessage } from "../../frontend/src/lib/bot/requests.ts";

const subject = "11111111-1111-4111-8111-111111111111";
const connectionId = "22222222-2222-4222-8222-222222222222";
const requestId = "33333333-3333-4333-8333-333333333333";
const session = { kind: "browser", subject, role: "authenticated", claims: {} };
const env = {
  BOT_REQUESTS_WEBHOOK_ENABLED: "true",
  BOT_REQUESTS_WEBHOOK_URL: "https://routine.example/hook",
  BOT_REQUESTS_WEBHOOK_ORIGIN: "https://routine.example",
  BOT_REQUESTS_WEBHOOK_PATH: "/hook",
  BOT_REQUESTS_WEBHOOK_KEY: "pilot-key-not-logged",
  BOT_REQUESTS_PILOT_SUBJECT: subject,
  BOT_REQUESTS_PILOT_CONNECTION_ID: connectionId,
};
const publicLookup = async () => ["8.8.8.8"];

function database({ stale, claim = false, instruction = '確認' }) {
  const sql = [];
  return {
    sql,
    async query(text) {
      sql.push(text);
      if (text.includes("FROM users")) return { rows: [{ id: "7" }] };
      if (text.includes("to_regclass")) return { rows: [{ present: true }] };
      if (text.includes("FROM bot_requests")) return { rows: [{ connection_id: connectionId, instruction, state: "pending", connection_open: true }] };
      if (text.includes("FROM bot_request_wakeups")) return { rows: [{ state: "reserved", stale }] };
      if (text.includes("SET state='reserved'")) return { rows: claim ? [{ reserved_at: "2026-12-14 13:00:00.123456+00" }] : [] };
      return { rows: [] };
    },
  };
}

for (const stale of [false, true]) {
  test(`a ${stale ? "stale" : "fresh"} reservation is not delivered or shown as accepted`, async () => {
    const db = database({ stale });
    let fetched = 0;
    const code = await notifySavedBotRequest(db, session, env, requestId, "initial", async () => {
      fetched += 1;
      return new Response(null, { status: 200 });
    });
    assert.equal(fetched, 0);
    assert.equal(code, stale ? "unknown" : "reserved");
    assert.equal(wakeMessage(code).includes("受け付け済み"), false);
    assert.equal(db.sql.some(text => text.includes("SET state='reserved'")), false);
  });
}

test("an explicit retry sends only a stale reservation", async () => {
  const fresh = database({ stale: false, claim: true });
  let fetched = 0;
  const fetchImpl = async () => { fetched += 1; return new Response(null, { status: 200 }); };
  assert.equal(await notifySavedBotRequest(fresh, session, env, requestId, "retry", fetchImpl), "reserved");
  assert.equal(fetched, 0);
  const stale = database({ stale: true, claim: true });
  assert.equal(await notifySavedBotRequest(stale, session, env, requestId, "retry", fetchImpl, publicLookup), "accepted");
  assert.equal(fetched, 1);
});

test("a held request never issues a new notification", async () => {
  const db = database({stale:true,claim:true,instruction:"確認\n参考資料：[旧資料](/documents/22)だけ使用"});
  const code = await notifySavedBotRequest(db,session,env,requestId,"retry",async ()=>assert.fail("unexpected delivery"),publicLookup);
  assert.equal(code,"skipped");
  assert.ok(!db.sql.some(sql=>sql.includes("bot_request_wakeups WHERE")));
});
