import assert from "node:assert/strict"
import { describe, it } from "node:test"
import {
  buildPasswordResetCallbackUrl,
  isPasswordRecoveryCallback,
  passwordResetRequestMessage,
  PASSWORD_RESET_PATH,
  validateNewPassword,
} from "./password-reset.ts"

describe("password reset helpers", () => {
  it("sends recovery traffic through the existing auth callback", () => {
    assert.equal(
      buildPasswordResetCallbackUrl("https://app.example"),
      "https://app.example/auth/callback?next=%2Fauth%2Fupdate-password",
    )
    assert.equal(PASSWORD_RESET_PATH, "/auth/update-password")
  })

  it("treats only recovery callbacks as password reset", () => {
    assert.equal(isPasswordRecoveryCallback("recovery"), true)
    assert.equal(isPasswordRecoveryCallback("signup"), false)
    assert.equal(isPasswordRecoveryCallback(null), false)
  })

  it("rejects short or mismatched passwords before calling Auth", () => {
    assert.equal(validateNewPassword("12345", "12345"), "パスワードは6文字以上で入力してください。")
    assert.equal(validateNewPassword("123456", "123457"), "同じパスワードを入力してください。")
    assert.equal(validateNewPassword("123456", "123456"), null)
  })

  it("does not mention whether the email is registered", () => {
    assert.equal(passwordResetRequestMessage().includes("登録"), false)
  })
})
