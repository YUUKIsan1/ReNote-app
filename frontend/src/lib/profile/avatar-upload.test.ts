import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { avatarUploadErrorMessage } from "./avatar-upload.ts"

describe("avatarUploadErrorMessage", () => {
  it("maps storage RLS 403 to a Japanese retry message", () => {
    assert.equal(
      avatarUploadErrorMessage({
        statusCode: "403",
        error: "Unauthorized",
        message: "new row violates row-level security policy",
      }),
      "画像を保存できませんでした。ログインし直してから再度お試しください。",
    )
  })

  it("keeps the login-state message", () => {
    assert.equal(
      avatarUploadErrorMessage(new Error("ログイン状態を確認できませんでした。")),
      "ログイン状態を確認できませんでした。",
    )
  })
})
