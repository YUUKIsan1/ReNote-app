import assert from "node:assert/strict";
import test from "node:test";
import { logBotOAuthEvent } from "../src/bot-oauth-observation.ts";
import * as observation from "../src/bot-oauth-observation.ts";

const trace = "2dc88c4f-f679-414e-a719-e819b89afc78";
await test("refresh reuse observation has fixed fields only, without IDs or hints", t => {
  const lines=capture(t);
  for(const [action,status,result] of [['refresh_reuse_revoked',200,'success'],['refresh_reuse_pending',503,'unavailable'],['refresh_binding_missing',503,'unavailable']]){
    logBotOAuthEvent(action,status,trace,{agent_hint:"ios"});
    assert.deepEqual(JSON.parse(lines.at(-1)[0]),{event:"bot.oauth",action,target_type:"bot_connection",result});
  }
});
function capture(t) {
  const original = console.info, lines = [];
  console.info = (...args) => lines.push(args);
  t.after(() => { console.info = original; });
  return lines;
}
await test("OAuth observations have only fixed event fields and an independent trace", t => {
  const lines = capture(t);
  logBotOAuthEvent("connection_created", 201, trace);
  assert.equal(lines.length, 1);
  assert.equal(lines[0].length, 1);
  assert.deepEqual(JSON.parse(lines[0][0]), {
    event: "bot.oauth", action: "connection_created", target_type: "bot_connection",
    result: "success", request_id: trace,
  });
});
await test("OAuth observations discard unsafe actions and non-HTTP status inputs", t => {
  const lines = capture(t);
  for (const [action, status] of [
    ["PRIVATE_EMAIL@example.com", 200], ["refresh_exchanged", "PRIVATE_TOKEN"],
    ["refresh_exchanged", new Error("PRIVATE_BODY")], ["refresh_exchanged", 0],
    ["refresh_exchanged", 600], ["refresh_exchanged", NaN],
  ]) logBotOAuthEvent(action, status, trace);
  assert.equal(lines.length, 0);
});
await test("OAuth observations never echo untrusted trace values", t => {
  const lines = capture(t);
  for (const value of [undefined, "PRIVATE_TOKEN", "https://private.example/?code=PRIVATE_CODE", {message:"PRIVATE_BODY"}]) {
    logBotOAuthEvent("consent_approved", 200, value);
  }
  const entries = lines.map(([line]) => JSON.parse(line));
  assert.equal(new Set(entries.map(e => e.request_id)).size, 4);
  for (const e of entries) assert.match(e.request_id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.doesNotMatch(JSON.stringify(lines), /PRIVATE_|https:|@|message/);
});
await test("OAuth observations distinguish redirects, refusals and unavailable responses", t => {
  const lines = capture(t);
  for (const status of [200, 302, 400, 401, 503]) logBotOAuthEvent("refresh_exchanged", status, trace);
  assert.deepEqual(lines.map(([line]) => JSON.parse(line).result), ["success", "success", "rejected", "rejected", "unavailable"]);
});
await test("a diagnostic sink failure never changes authorization behavior", t => {
  const original = console.info;
  console.info = () => { throw new Error("fixture sink unavailable"); };
  t.after(() => { console.info = original; });
  assert.doesNotThrow(() => logBotOAuthEvent("consent_approved", 200, trace));
});

await test("client hints classify only two headers into fixed, coarse categories", () => {
  for (const [agent, mode, expectedAgent, expectedMode] of [
    ["Mozilla/5.0 (iPhone; CPU iPhone OS 18_0) AppleWebKit/605.1.15", "cors", "ios", "cors"],
    ["Mozilla/5.0 (Linux; Android 15) Chrome/130", "same-origin", "android", "same-origin"],
    ["Mozilla/5.0 (Macintosh) AppleWebKit/537.36 Chrome/130", "navigate", "other_browser", "navigate"],
    ["curl/8 PRIVATE_AGENT", "no-cors", "other", "no-cors"],
    ["PRIVATE_EMAIL@example.com", "PRIVATE_TOKEN", "other", "other"],
    ["Mozilla/5.0 (iPad)", "missing", "ios", "other"],
    [null, null, "missing", "missing"],
  ]) {
    const calls = [];
    const hints = observation.readBotOAuthClientHints({ get(name) {
      calls.push(name);
      return name === "user-agent" ? agent : mode;
    }});
    assert.deepEqual(calls, ["user-agent", "sec-fetch-mode"]);
    assert.deepEqual(hints, { agent_hint: expectedAgent, fetch_hint: expectedMode });
  }
});
await test("client hint lookup failure cannot break authorization", () => {
  assert.deepEqual(observation.readBotOAuthClientHints({ get() { throw new Error("PRIVATE_HEADER"); }}), {
    agent_hint: "missing", fetch_hint: "missing",
  });
});
await test("consent observations allowlist hints without echoing raw headers or extra fields", t => {
  const lines = capture(t);
  logBotOAuthEvent("consent_approved", 200, trace, {
    agent_hint: "ios", fetch_hint: "cors", cookie: "PRIVATE_COOKIE", url: "PRIVATE_URL",
  });
  assert.deepEqual(JSON.parse(lines[0][0]), {
    event: "bot.oauth", action: "consent_approved", target_type: "bot_connection",
    result: "success", request_id: trace, agent_hint: "ios", fetch_hint: "cors",
  });
  for (const value of [
    { agent_hint: "PRIVATE_AGENT", fetch_hint: "PRIVATE_TOKEN", message: "PRIVATE_BODY" },
    "PRIVATE_HEADER", null, ["PRIVATE_COOKIE"],
  ]) logBotOAuthEvent("consent_prepared", 200, trace, value);
  assert.deepEqual(JSON.parse(lines[1][0]), {
    event: "bot.oauth", action: "consent_prepared", target_type: "bot_connection",
    result: "success", request_id: trace, agent_hint: "other", fetch_hint: "other",
  });
  for (const [line] of lines.slice(2)) assert.equal(Object.keys(JSON.parse(line)).length, 5);
  assert.doesNotMatch(JSON.stringify(lines), /PRIVATE_|cookie|url|message/);
});
