import assert from "node:assert/strict";
import test from "node:test";
import {
  encodeBotCursor,
  decodeBotCursor,
  encodeBotRequestCursor,
  decodeBotRequestCursor,
  InvalidBotCursor,
} from "../src/bot-cursor.ts";
const secret = crypto.randomUUID() + crypto.randomUUID();
const token = {
  subject: crypto.randomUUID(),
  connectionId: crypto.randomUUID(),
  clientId: "fixture",
  providerGrantId: "grant",
  issuer: "https://issuer.example",
  resource: "https://worker.example/mcp",
  scopes: ["tasks:read"],
  consentVersion: 1,
};
const input = { limit: 20, project_id: "7", status: "pending" };
test("Bot cursor authenticates actor, connection, scopes and filters and resists tampering", async () => {
  const cursor = await encodeBotCursor(
    secret,
    token,
    input,
    "9223372036854775807",
  );
  assert.equal(
    await decodeBotCursor(secret, token, { ...input, cursor }),
    "9223372036854775807",
  );
  assert.equal(await decodeBotCursor(secret, token, input), null);
  for (const changed of [
    { subject: crypto.randomUUID() },
    { connectionId: crypto.randomUUID() },
    { clientId: "other" },
    { scopes: ["resume:read"] },
  ])
    await assert.rejects(
      decodeBotCursor(secret, { ...token, ...changed }, { ...input, cursor }),
      InvalidBotCursor,
    );
  for (const changed of [
    { project_id: "8" },
    { status: "approved" },
    { limit: 50 },
    { cursor: "x" + cursor.slice(1) },
    { cursor: "x".repeat(2049) },
  ])
    await assert.rejects(
      decodeBotCursor(secret, token, { ...input, cursor, ...changed }),
      InvalidBotCursor,
    );
  await assert.rejects(
    decodeBotCursor("another-disposable-fixture-key-with-32-bytes", token, {
      ...input,
      cursor,
    }),
    InvalidBotCursor,
  );
  assert.doesNotMatch(
    atob(cursor.split(".")[0].replace(/-/g, "+").replace(/_/g, "/")),
    new RegExp(token.subject),
  );
});

test("Bot cursor expires after fifteen minutes", async () => {
  const realNow = Date.now;
  let cursor;
  try {
    Date.now = () => realNow() - 901000;
    cursor = await encodeBotCursor(secret, token, input, "1");
  } finally {
    Date.now = realNow;
  }
  await assert.rejects(
    decodeBotCursor(secret, token, { ...input, cursor }),
    InvalidBotCursor,
  );
});

test("request cursors are signed to the connection, filter and limit", async () => {
  const requestToken = { ...token, scopes: ["bot_requests:read", "documents:draft:create"] };
  const filter = { view: "pending", limit: 20 };
  const last = { at: "2026-11-07T01:02:03.000004Z", id: crypto.randomUUID() };
  const cursor = await encodeBotRequestCursor(secret, requestToken, filter, last);
  assert.deepEqual(await decodeBotRequestCursor(secret, requestToken, { ...filter, cursor }), last);
  assert.equal(await decodeBotRequestCursor(secret, requestToken, filter), null);
  await assert.rejects(decodeBotRequestCursor(secret, { ...requestToken, connectionId: crypto.randomUUID() }, { ...filter, cursor }), InvalidBotCursor);
  await assert.rejects(decodeBotRequestCursor(secret, { ...requestToken, subject: crypto.randomUUID() }, { ...filter, cursor }), InvalidBotCursor);
  await assert.rejects(decodeBotRequestCursor(secret, requestToken, { view: "completed", limit: 20, cursor }), InvalidBotCursor);
  await assert.rejects(decodeBotRequestCursor(secret, requestToken, { view: "pending", limit: 21, cursor }), InvalidBotCursor);
  assert.doesNotMatch(atob(cursor.split(".")[0].replace(/-/g, "+").replace(/_/g, "/")), new RegExp(requestToken.subject));
});

test("an overnight cursor and a default-list cursor never continue each other", async () => {
  const requestToken = { ...token, scopes: ["bot_requests:read"] };
  const last = { at: "2026-12-02T16:00:00.000001Z", id: crypto.randomUUID() };
  const night = await encodeBotRequestCursor(secret, requestToken, { view: "pending", limit: 20, mode: "overnight" }, last);
  assert.deepEqual(await decodeBotRequestCursor(secret, requestToken, { view: "pending", limit: 20, mode: "overnight", cursor: night }), last);
  await assert.rejects(decodeBotRequestCursor(secret, requestToken, { view: "pending", limit: 20, cursor: night }), InvalidBotCursor);
  const plain = await encodeBotRequestCursor(secret, requestToken, { view: "pending", limit: 20 }, last);
  await assert.rejects(decodeBotRequestCursor(secret, requestToken, { view: "pending", limit: 20, mode: "overnight", cursor: plain }), InvalidBotCursor);
});

test("completed request cursors keep the default received direction separate from sent", async () => {
  const actor = { ...token, scopes: ["bot_requests:read", "bot_requests:create"] };
  const last = { at: "2026-12-02T16:00:00.123456Z", id: crypto.randomUUID() };
  const filter = { view: "completed", limit: 1 };
  for (const direction of ["received", "sent"]) {
    const cursor = await encodeBotRequestCursor(secret, actor, { ...filter, direction }, last);
    const page = { ...filter, direction, cursor };
    assert.deepEqual(await decodeBotRequestCursor(secret, actor, page), last);
    const other = direction === "sent" ? "received" : "sent";
    await assert.rejects(decodeBotRequestCursor(secret, actor, { ...page, direction: other }), InvalidBotCursor);
    const implicit = decodeBotRequestCursor(secret, actor, { ...filter, cursor });
    if (direction === "received") assert.deepEqual(await implicit, last);
    else await assert.rejects(implicit, InvalidBotCursor);
  }
});
