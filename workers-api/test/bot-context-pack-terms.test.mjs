import assert from "node:assert/strict";
import test from "node:test";
import { contextPackSchema, queryBotContextPack } from "../src/bot-context-pack.ts";
import { redoInstruction } from "../src/bot-inbox.ts";
import { appendOvernightNote, LEGACY_OVERNIGHT_INSTRUCTION } from "../../shared/bot-overnight.ts";
import { overnightInstruction } from "../src/bot-requests.ts";

async function searchTerms(instruction, request_mode = "overnight") {
  const session = { kind:"bot", userId:"1", connectionId:crypto.randomUUID(),
    subject:crypto.randomUUID(), scopes:["context:read","bot_requests:read"] };
  let terms;
  const client = { async query(sql, args) {
    if (!sql.includes("AS match_rank")) return {rows:[{title:"予算", request_mode, instruction}]};
    terms = args[9];
    return {rows:[{task_id:"2"}]};
  } };
  await queryBotContextPack(client, session, contextPackSchema.parse({bot_request_id:crypto.randomUUID()}), false);
  return terms;
}

test("overnight packs use the same title and note terms as regular requests, even with a legacy template", async () => {
  const regular = await searchTerms("経費", "standard");
  assert.deepEqual(regular.sort(), ["予算", "経費"].sort());
  for (const prompt of [overnightInstruction("経費"), appendOvernightNote(LEGACY_OVERNIGHT_INSTRUCTION, "経費")]) {
    assert.deepEqual((await searchTerms(prompt)).sort(), regular);
  }
  assert.deepEqual(await searchTerms(overnightInstruction()), ["予算"]);
});

test("corrections, original note and title survive repeated redos and the eight-term budget", async () => {
  const redo = redoInstruction("交通費", redoInstruction("宿泊費", overnightInstruction("経費")));
  for (const mode of ["overnight", "deadline"]) {
    assert.deepEqual((await searchTerms(redo, mode)).sort(), ["予算", "経費", "宿泊費", "交通費"].sort());
  }
  const long = await searchTerms(redoInstruction("旅費 費用 締切 負担 配分 承認 上限 計算 明細", overnightInstruction("経費")));
  assert.equal(long.length, 8);
  for (const term of ["予算", "経費", "旅費"]) assert.ok(long.includes(term));
  assert.deepEqual((await searchTerms(redoInstruction("運賃", "経費"))).sort(), ["運賃", "経費", "予算"].sort());
});

test("a similar heading in an ordinary request cannot erase the owner's terms on redo", async () => {
  const instruction = redoInstruction("短く", "【朝までの制作パック】経費以外は不可");
  assert.ok((await searchTerms(instruction)).includes("経費以外"));
});
