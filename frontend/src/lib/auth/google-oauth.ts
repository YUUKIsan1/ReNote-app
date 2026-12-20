export function googleOAuthAuthorizationUrl(
  value: string | null,
  supabaseUrl: string,
): string {
  try {
    if (!value) throw new Error("missing URL")
    const authorizationUrl = new URL(value)
    const expectedOrigin = new URL(supabaseUrl).origin
    if (authorizationUrl.protocol !== "https:" || authorizationUrl.origin !== expectedOrigin) {
      throw new Error("unexpected origin")
    }
    return authorizationUrl.toString()
  } catch {
    throw new Error("Googleログインを開始できませんでした。ページを再読み込みして、もう一度お試しください。")
  }
}
