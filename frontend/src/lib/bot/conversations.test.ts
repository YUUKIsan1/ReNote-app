import assert from "node:assert/strict"
import { test } from "node:test"
import { completionDeadline, conversationItems, localDeadlineValue, overnightNoteLength, OVERNIGHT_NOTE_MAX_CHARS, OVERNIGHT_COPY } from "./conversations.ts"

test("a conversation remains one item with its latest request", () => {
  const rows = [{id:"1",created_at:"2026-11-25T00:00:00Z",conversation_id:"1"},{id:"2",created_at:"2026-11-26T00:00:00Z",conversation_id:"1"},{id:"3",created_at:"2026-11-25T01:00:00Z"}]
  assert.deepEqual(conversationItems(rows).map(row=>row.id),["2","3"])
})
test("completion deadlines reject empty, past, or out-of-period inputs", () => {
  const now=Date.parse("2026-11-25T00:00:00Z"),max="2026-12-02T00:00:00Z"
  for(const value of ["","bad","2026-11-24T12:00","2026-12-03T12:00"]) assert.throws(()=>completionDeadline(value,max,undefined,now))
  assert.ok(completionDeadline("2026-11-26T12:00",max,undefined,now).endsWith("Z"))
})

test("invalid calendar dates are not silently normalized", () => {
  assert.throws(() => completionDeadline("2027-02-30T12:00", "2027-03-03T00:00:00Z", undefined, Date.parse("2027-02-25T00:00:00Z")))
})

test("server minimum is inclusive and an early deadline names its JST bound", () => {
  const now=Date.parse("2026-12-01T01:00:00Z"),min="2026-12-01T01:05:00Z",max="2026-12-08T01:00:00Z"
  assert.throws(()=>completionDeadline(localDeadlineValue("2026-12-01T01:04:00Z"),max,min,now),/最短.*12月1日.*10:05.*日本時間/)
  assert.equal(completionDeadline(localDeadlineValue(min),max,min,now),min.replace("Z",".000Z"))
  assert.equal(completionDeadline(localDeadlineValue(max),max,min,now),max.replace("Z",".000Z"))
  assert.throws(()=>completionDeadline(localDeadlineValue("2026-12-08T01:01:00Z"),max,min,now),/7日/)
  assert.equal(localDeadlineValue("2026-12-01T01:05:30Z",true),localDeadlineValue("2026-12-01T01:06:00Z"))
})

test("overnight note length counts trimmed code points like the Worker", () => {
  assert.equal(overnightNoteLength("  あいう  "), 3)
  assert.equal(overnightNoteLength("𠮷".repeat(OVERNIGHT_NOTE_MAX_CHARS)), 500)
  assert.match(OVERNIGHT_COPY, /完了希望の朝7時/)
  assert.match(OVERNIGHT_COPY, /Bot側の夜間設定が必要/)
  assert.match(OVERNIGHT_COPY, /通知は保存時に送られる場合があります/)
})
