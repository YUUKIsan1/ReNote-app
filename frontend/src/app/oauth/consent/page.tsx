import { redirect } from "next/navigation"
import { OAuthConsentClient, type OAuthConsentDetails } from "@/components/auth/OAuthConsentClient"
import { createLoginPath } from "@/lib/auth/redirects"
import { createSupabaseServerClient } from "@/lib/supabase/server"

function firstParam(value: string | string[] | undefined) {
  return Array.isArray(value) ? value[0] : value
}

export default async function OAuthConsentPage({
  searchParams,
}: {
  searchParams: Promise<{ authorization_id?: string | string[] }>
}) {
  const params = await searchParams
  const authorizationId = firstParam(params.authorization_id)?.trim()

  if (!authorizationId) {
    return <OAuthConsentClient initialError="接続リクエストが見つかりません。ChatGPTから接続をやり直してください。" />
  }

  const supabase = await createSupabaseServerClient()
  const { data: { user } } = await supabase.auth.getUser()
  const consentPath = `/oauth/consent?${new URLSearchParams({ authorization_id: authorizationId })}`

  if (!user) {
    redirect(createLoginPath(consentPath))
  }

  const { data, error } = await supabase.auth.oauth.getAuthorizationDetails(authorizationId)

  if (error || !data) {
    return <OAuthConsentClient initialError="接続リクエストを確認できませんでした。期限切れの場合は、ChatGPTから接続をやり直してください。" />
  }

  if ("redirect_url" in data) {
    redirect(data.redirect_url)
  }

  return <OAuthConsentClient details={data satisfies OAuthConsentDetails} />
}
