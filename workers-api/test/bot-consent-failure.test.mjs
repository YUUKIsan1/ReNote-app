import assert from "node:assert/strict";
import test from "node:test";
import { ConsentError } from "../src/bot-consent.ts";
import { BotPasskeyError } from "../src/bot-passkey-auth.ts";
import { AuthenticationError } from "../src/auth.ts";
import { withConsentStage, consentFailureDetails, logConsentFailure } from "../src/bot-consent-failure.ts";

await test("unexpected consent failures expose a finite stage/reason, without raw errors", async () => {
  for (const [raw, reason] of [
    [{code:"23514",constraint:"bot_connections_scopes_check"},"scope_schema"],
    [{code:"42501"},"db_permissions"], [{code:"23505"},"db_constraint"],
    [{code:"57014"},"db_timeout"], [{message:"Query read timeout"},"db_timeout"],
    [{code:"08006"},"db_connection"], [{code:"ECONNRESET"},"db_connection"],
    [{code:"SECRET",message:"SECRET_BODY",stack:"SECRET_STACK"},"unavailable"],
    [null,"unavailable"], ["SECRET_TOKEN","unavailable"],
  ]) {
    await assert.rejects(withConsentStage("connection_save", async () => {throw raw;}), error => {
      assert.deepEqual(consentFailureDetails(error), {stage:"connection_save",reason});
      assert.deepEqual(Object.keys(error).sort(), ["reason", "stage"]);
      assert.doesNotMatch(JSON.stringify(error), /SECRET|23514|bot_connections_scopes_check/);
      assert.equal(error.cause, undefined);
      return true;
    });
  }
});
await test("credential and consent rejections keep their original error and behavior", async () => {
  for (const error of [new ConsentError(),new BotPasskeyError(),new AuthenticationError()]) {
    await assert.rejects(withConsentStage("passkey_verification", async () => {throw error;}), e => e === error);
  }
  assert.equal(await withConsentStage("authorization", async () => 7), 7);
});
await test("diagnostics ignore forged fields, arbitrary exceptions and throwing properties", async () => {
  assert.deepEqual(consentFailureDetails({stage:"authorization",reason:"db_permissions"}), {stage:"unknown",reason:"unavailable"});
  const hostile = Object.defineProperty({}, "code", {get(){throw new Error("SECRET");}});
  await assert.rejects(withConsentStage("authorization", async () => {throw hostile;}), e => {
    e.stage = "SECRET_STAGE"; e.reason = ["SECRET_REASON"];
    assert.deepEqual(consentFailureDetails(e), {stage:"unknown",reason:"unavailable"});
    return true;
  });
});
await test("failure logging emits only finite fields and never affects the result", async t => {
  const original=console.info, lines=[];
  t.after(()=>{console.info=original;});
  console.info=(...args)=>lines.push(args);
  await assert.rejects(withConsentStage("account_check", async()=>{throw {code:"42501",detail:"SECRET_BODY"};}), e=>{
    logConsentFailure(e);
    return true;
  });
  assert.deepEqual(lines.map(args=>JSON.parse(args[0])), [{event:"bot.oauth.consent_failure",stage:"account_check",reason:"db_permissions"}]);
  assert.equal(lines[0].length,1);
  console.info=()=>{throw new Error("SECRET_SINK");};
  assert.doesNotThrow(()=>logConsentFailure(new Error("SECRET")));
});
