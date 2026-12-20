import assert from 'node:assert/strict';
import test from 'node:test';
import { botDeadlinePolicy, botDeadlineWindow } from '../src/bot-request-deadlines.ts';
const now=Date.parse('2026-12-01T01:00:00Z');
test('non-notifiable requests use server polling guidance; notification keeps the current lower bound',()=>{
 const slow=botDeadlineWindow(false,undefined,now),fast=botDeadlineWindow(true,undefined,now);
 assert.equal(Date.parse(slow.min_due_at)-now,300000);
 assert.equal(Date.parse(fast.min_due_at),now);
 for(const window of [slow,fast]){
  assert.equal(Date.parse(window.recommended_due_at)-now,900000);
  assert.equal(Date.parse(window.max_due_at)-now,7*86400000);
 }
});
test('optional durations are validated, recommendations never precede the minimum',()=>{
 const policy=botDeadlinePolicy({BOT_REQUEST_TARGET_FETCH_INTERVAL_MS:'1200000',BOT_REQUEST_RECOMMENDED_DUE_OFFSET_MS:'600000'});
 assert.equal(Date.parse(botDeadlineWindow(false,policy,now).recommended_due_at)-now,1200000);
 assert.equal(Date.parse(botDeadlineWindow(true,policy,now).recommended_due_at)-now,600000);
 for(const value of ['', '0', '-1', 'NaN', 'Infinity', '1.5', '1e9', '0xff', String(7*86400000), '9999999999999999999']){
  assert.deepEqual(botDeadlinePolicy({BOT_REQUEST_TARGET_FETCH_INTERVAL_MS:value,BOT_REQUEST_RECOMMENDED_DUE_OFFSET_MS:value}),botDeadlinePolicy());
 }
});
