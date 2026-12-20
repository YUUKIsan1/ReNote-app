export const PASSWORD_RESET_PATH = "/auth/update-password"
export const PASSWORD_MIN_LENGTH = 6

export function buildPasswordResetCallbackUrl(origin: string) {
  const url = new URL("/auth/callback", origin)
  url.searchParams.set("next", PASSWORD_RESET_PATH)
  return url.toString()
}

export function isPasswordRecoveryCallback(type: string | null | undefined) {
  return type === "recovery"
}

export function validateNewPassword(password: string, confirmation: string) {
  if (password.length < PASSWORD_MIN_LENGTH) {
    return "パスワードは6文字以上で入力してください。"
  }

  if (password !== confirmation) {
    return "同じパスワードを入力してください。"
  }

  return null
}

export function passwordResetRequestMessage() {
  return "再設定用の案内を送信しました。メールが届いたら、リンクから新しいパスワードを設定してください。"
}
