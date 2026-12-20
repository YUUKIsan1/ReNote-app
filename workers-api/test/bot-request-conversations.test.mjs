import assert from "node:assert/strict";
import test from "node:test";
import { conversationBotRequestCreateSchema, botRequestConversationsEnabled } from "../src/bot-requests.ts";

const input = () => ({ client_operation_id: crypto.randomUUID(), connection_id: crypto.randomUUID(), source_kind: "task", source_id: "12", expected_source_version: "1:2026-11-25T00:00:00.000000Z", operation: "create_document_draft", instruction: "確認する" });
test("conversation fields stay opt-in and require a matching deadline mode", () => {
  assert.equal(botRequestConversationsEnabled({}), false);
  assert.equal(botRequestConversationsEnabled({ BOT_REQUEST_CONVERSATIONS_ENABLED: "1" }), false);
  assert.equal(botRequestConversationsEnabled({ BOT_REQUEST_CONVERSATIONS_ENABLED: "true" }), true);
  for (const patch of [{request_mode:"deadline"},{request_mode:"immediate",due_at:"2026-11-26T09:00:00Z"},{due_at:"2026-11-26T09:00:00Z"},{request_mode:"deadline",due_at:"2026-11-26T09:00:00"},{conversation_id:crypto.randomUUID()}]) {
    assert.equal(conversationBotRequestCreateSchema.safeParse({...input(),...patch}).success,false);
  }
  assert.equal(conversationBotRequestCreateSchema.safeParse({...input(),request_mode:"immediate"}).success,true);
  assert.equal(conversationBotRequestCreateSchema.parse({...input(),request_mode:"deadline",due_at:"2026-11-26T09:00:00+09:00"}).due_at,"2026-11-26T00:00:00.000Z");
});
test("legacy requests gain no fingerprint-changing defaults", () => {
  const raw=input();
  assert.deepEqual(conversationBotRequestCreateSchema.parse(raw),{...raw,include_source_text:false});
});
