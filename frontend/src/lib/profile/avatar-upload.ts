export function avatarUploadErrorMessage(error: unknown): string {
  const record = error && typeof error === "object" ? (error as { message?: unknown; statusCode?: unknown }) : null
  const message = typeof record?.message === "string" ? record.message : error instanceof Error ? error.message : ""
  const statusCode = String(record?.statusCode ?? "")

  if (
    statusCode === "403" ||
    /row-level security|accessdenied|not authorized|unauthorized/i.test(message)
  ) {
    return "画像を保存できませんでした。ログインし直してから再度お試しください。"
  }

  if (/ログイン状態を確認できませんでした/.test(message)) {
    return message
  }

  return "画像をアップロードできませんでした。"
}
