import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { test } from "node:test"
import { serializeTaskScheduledAt, toDateTimeInputValue } from "./scheduled-at.ts"

for (const [zone, expected] of [["Asia/Tokyo", "2026-11-25T11:00:00.000Z"], ["UTC", "2026-11-25T20:00:00.000Z"], ["America/Los_Angeles", "2026-11-26T04:00:00.000Z"]]) {
  test(`Task期限は${zone}の入力を同じ瞬間のUTCにし、端末で同じ時刻に戻せる`, () => {
    const script = `import {serializeTaskScheduledAt} from ${JSON.stringify(new URL("./scheduled-at.ts", import.meta.url).href)};const iso=serializeTaskScheduledAt('2026-11-25T20:00');const date=new Date(iso);process.stdout.write(JSON.stringify({iso,hour:date.getHours(),day:date.getDate()}));`
    const result = JSON.parse(execFileSync(process.execPath, ["--experimental-strip-types", "--input-type=module", "-e", script], { env: { ...process.env, TZ: zone }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }))
    assert.deepEqual(result, { iso: expected, hour: 20, day: 25 })
  })
}

test("Task期限は明示offsetをUTCへ正規化し、空欄による解除を維持する", () => {
  assert.equal(serializeTaskScheduledAt("2026-11-25T20:00:00+09:00"), "2026-11-25T11:00:00.000Z")
  assert.equal(serializeTaskScheduledAt("2026-11-25T11:00:00.000Z"), "2026-11-25T11:00:00.000Z")
  assert.equal(serializeTaskScheduledAt(""), "")
})

test("Task期限は不正な日時や存在しない日を拒否し、別の日へ丸めない", () => {
  for (const invalid of ["invalid", "2026-02-30T20:00", "2026-13-01T20:00", "2026-11-25T24:00", "2026-11-25T20:60", "2026-11-25T20:00Z?x=1"]) {
    assert.throws(() => serializeTaskScheduledAt(invalid), /期限に有効な日時/)
  }
})

test("DSTで存在しないローカル時刻を黙って繰り上げない", () => {
  const script = `import{serializeTaskScheduledAt}from ${JSON.stringify(new URL("./scheduled-at.ts", import.meta.url).href)};try{serializeTaskScheduledAt('2026-03-08T02:30');process.stdout.write('accepted')}catch{process.stdout.write('rejected')}`
  assert.equal(execFileSync(process.execPath, ["--experimental-strip-types", "--input-type=module", "-e", script], { env: { ...process.env, TZ: "America/Los_Angeles" }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }), "rejected")
})

test("期限は端末の現地時刻で分まで表示し、未設定や不正な値は空欄にする", () => {
  assert.equal(toDateTimeInputValue(new Date(2026, 0, 2, 3, 4, 59).toISOString()), "2026-01-02T03:04")
  for (const value of [null, undefined, "", "invalid"]) {
    assert.equal(toDateTimeInputValue(value), "")
  }
})
