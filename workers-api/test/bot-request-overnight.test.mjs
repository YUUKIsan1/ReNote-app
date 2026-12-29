import assert from "node:assert/strict";
import test from "node:test";
import { readOvernightNote } from "../../shared/bot-overnight.ts";
import { overnightDueAt, overnightInstruction, OVERNIGHT_INSTRUCTION, botRequestOvernightEnabled, overnightBotRequestCreateSchema,
  overnightBotRequestReadSchema, overnightBotRequestExchangeReadSchema, botRequestReadSchema } from "../src/bot-requests.ts";

const at = iso => overnightDueAt(Date.parse(iso));
test("overnight due time is the next 07:00 JST, or the following day when under 4 hours away", () => {
  assert.equal(at("2026-12-02T12:00:00.000Z"), "2026-12-02T22:00:00.000Z"); // 21:00 JST -> 07:00 next morning (10h)
  assert.equal(at("2026-12-02T17:59:59.000Z"), "2026-12-02T22:00:00.000Z"); // 02:59:59 JST, just over 4h
  assert.equal(at("2026-12-02T18:00:00.000Z"), "2026-12-02T22:00:00.000Z"); // exactly 4h still counts
  assert.equal(at("2026-12-02T18:00:01.000Z"), "2026-12-03T22:00:00.000Z"); // 03:00:01 JST -> next day
  assert.equal(at("2026-12-02T22:00:00.000Z"), "2026-12-03T22:00:00.000Z"); // 07:00 JST itself
  assert.equal(at("2026-12-02T23:30:00.000Z"), "2026-12-03T22:00:00.000Z"); // 08:30 JST
  assert.equal(at("2026-12-31T21:00:00.000Z"), "2027-01-01T22:00:00.000Z"); // year boundary, 06:00 JST
});

test("the overnight instruction is the fixed template plus the optional note", () => {
  assert.ok(OVERNIGHT_INSTRUCTION.startsWith("【朝までの制作パック】"));
  assert.match(OVERNIGHT_INSTRUCTION, /この対象（添付の本文）/);
  assert.doesNotMatch(OVERNIGHT_INSTRUCTION, /このTask|このDocument/);
  assert.ok(OVERNIGHT_INSTRUCTION.includes("公開・承認はしないでください。"));
  assert.equal(overnightInstruction(), OVERNIGHT_INSTRUCTION);
  assert.equal(overnightInstruction("短めに"), `${OVERNIGHT_INSTRUCTION}\n\n本人の一言：\n短めに`);
  assert.ok(new TextEncoder().encode(overnightInstruction("𠮷".repeat(500))).length <= 4096);
});

test("overnight defaults defer to the owner's reference limits", () => {
  const instruction = overnightInstruction("前稿だけを参照してください");
  assert.match(instruction, /本人の一言.*参照範囲.*優先/);
  assert.match(instruction, /許可.*get_style_note/);
  assert.doesNotMatch(instruction, /最初に get_style_note/);
  assert.equal(readOvernightNote(instruction), "前稿だけを参照してください");
});

test("overnight reissue reads only the optional note and preserves saved requests", () => {
  assert.equal(readOvernightNote(overnightInstruction()), "");
  assert.equal(readOvernightNote("旧テンプレート\n\n本人の一言：\n短めに"), "短めに");
  const note = "改行も保持\n\n本人の一言：\nこの行もひとことに含める";
  assert.equal(readOvernightNote(overnightInstruction(note)), note);
});

test("the 03:05 JST routine follows the 03:00 cutoff for the same morning's queue", () => {
  const today = "2026-12-02T22:00:00.000Z";
  const tomorrow = "2026-12-03T22:00:00.000Z";
  for (const instant of ["2026-12-02T16:00:00.001Z", "2026-12-02T17:59:59.999Z", "2026-12-02T18:00:00.000Z"])
    assert.equal(at(instant), today); // after 01:00 JST, through exactly 03:00
  assert.equal(at("2026-12-02T18:00:00.001Z"), tomorrow);
  assert.equal(at("2026-12-02T18:05:00.000Z"), tomorrow);
});

test("overnight switches count only when both are exactly true", () => {
  assert.equal(botRequestOvernightEnabled({ BOT_REQUEST_OVERNIGHT_ENABLED: "true", BOT_REQUEST_CONVERSATIONS_ENABLED: "true" }), true);
  for (const env of [{}, { BOT_REQUEST_OVERNIGHT_ENABLED: "true" }, { BOT_REQUEST_OVERNIGHT_ENABLED: "TRUE", BOT_REQUEST_CONVERSATIONS_ENABLED: "true" },
    { BOT_REQUEST_OVERNIGHT_ENABLED: "1", BOT_REQUEST_CONVERSATIONS_ENABLED: "true" }, { BOT_REQUEST_OVERNIGHT_ENABLED: "true", BOT_REQUEST_CONVERSATIONS_ENABLED: "false" }])
    assert.equal(botRequestOvernightEnabled(env), false);
});

test("overnight schemas stay strict and the default list schema has no mode", () => {
  const base = { client_operation_id: crypto.randomUUID(), connection_id: crypto.randomUUID(), source_kind: "task", source_id: "1",
    expected_source_version: "1:2026-12-02T00:00:00.000000Z", operation: "create_document_draft", request_mode: "overnight" };
  assert.equal(overnightBotRequestCreateSchema.parse({ ...base, overnight_note: " a " }).overnight_note, "a");
  assert.equal(overnightBotRequestCreateSchema.parse(base).include_source_text, false);
  for (const extra of [{ due_at: "2026-12-03T22:00:00Z" }, { instruction: "x" }, { target_status: "pending" }, { overnight_note: "x".repeat(501) }])
    assert.equal(overnightBotRequestCreateSchema.safeParse({ ...base, ...extra }).success, false);
  assert.equal(botRequestReadSchema.safeParse({ mode: "overnight" }).success, false);
  assert.equal(overnightBotRequestReadSchema.parse({ mode: "overnight" }).mode, "overnight");
  assert.equal(overnightBotRequestReadSchema.safeParse({ mode: "deadline" }).success, false);
  assert.equal(overnightBotRequestExchangeReadSchema.safeParse({ direction: "sent", view: "completed", mode: "overnight" }).success, false);
  assert.equal(overnightBotRequestExchangeReadSchema.parse({ mode: "overnight" }).direction, "received");
});
