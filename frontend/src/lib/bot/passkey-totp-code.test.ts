import assert from "node:assert/strict"
import { test } from "node:test"
import {
  isBotTotpFactorName,
  normalizeTotpCode,
  totpQrImageSource,
} from "./passkey-totp-code.ts"

test("TOTP code normalisation accepts digits with space/hyphen separators and full-width input", () => {
  for (const [raw, code] of [
    ["123456", "123456"],
    ["123 456", "123456"],
    ["123-456", "123456"],
    ["１２３４５６", "123456"],
    ["１２３　４５６", "123456"],
    ["１２３－４５６", "123456"],
  ])
    assert.equal(normalizeTotpCode(raw), code, raw)
  for (const raw of ["12345", "1234567", "12a456", "", "123 456 7", "1 2 3 4 5 6 7"])
    assert.equal(normalizeTotpCode(raw), null, raw)
  assert.equal(normalizeTotpCode("1-2-3-4-5-6"), null)
})
test("QR image source only accepts SVG", () => {
  assert.equal(totpQrImageSource("data:image/svg+xml;utf-8,<svg/>"), "data:image/svg+xml;utf-8,<svg/>")
  assert.match(totpQrImageSource("<svg></svg>")!, /^data:image\/svg\+xml;utf-8,%3Csvg/)
  assert.equal(totpQrImageSource("javascript:alert(1)"), null)
  assert.equal(totpQrImageSource("data:text/html,<svg>"), null)
})
test("only factors created by the Bot screen are cleanup targets", () => {
  assert.equal(isBotTotpFactorName("ReNote Bot 1a2b3c4d"), true)
  assert.equal(isBotTotpFactorName("My phone"), false)
  assert.equal(isBotTotpFactorName(undefined), false)
})
