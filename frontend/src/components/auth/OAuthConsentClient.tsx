"use client"

import { ActionLabel } from "@/components/common/ActionFeedback"
import { useState } from "react"
import { Check, Inbox, LockKeyhole, ShieldCheck, UserRound } from "lucide-react"
import { createSupabaseBrowserClient } from "@/lib/supabase/client"

export interface OAuthConsentDetails {
  authorization_id: string
  redirect_uri: string
  client: {
    id: string
    name: string
    uri: string
    logo_uri: string
  }
  user: {
    id: string
    email: string
  }
  scope: string
}

interface OAuthConsentClientProps {
  details?: OAuthConsentDetails
  initialError?: string
}

type Decision = "approve" | "deny"

const SCOPE_LABELS: Record<string, string> = {
  openid: "ReNoteアカウントとして本人確認する",
  email: "メールアドレスを確認する",
  profile: "表示名などのプロフィールを確認する",
  phone: "電話番号を確認する",
}

function urlHost(value: string) {
  try {
    return new URL(value).host
  } catch {
    return value
  }
}

export function OAuthConsentClient({ details, initialError }: OAuthConsentClientProps) {
  const [decision, setDecision] = useState<Decision | null>(null)
  const [error, setError] = useState<string | null>(initialError ?? null)

  const clientName = details?.client.name.trim() || "外部アプリ"
  const clientHost = details?.client.uri ? urlHost(details.client.uri) : null
  const redirectHost = details?.redirect_uri ? urlHost(details.redirect_uri) : null
  const scopes = details?.scope.split(/\s+/).filter(Boolean) ?? []

  async function submitDecision(nextDecision: Decision) {
    if (!details) return

    setDecision(nextDecision)
    setError(null)

    try {
      const supabase = createSupabaseBrowserClient()
      const response = nextDecision === "approve"
        ? await supabase.auth.oauth.approveAuthorization(details.authorization_id, {
            skipBrowserRedirect: true,
          })
        : await supabase.auth.oauth.denyAuthorization(details.authorization_id, {
            skipBrowserRedirect: true,
          })

      if (response.error || !response.data?.redirect_url) {
        throw response.error ?? new Error("OAuth redirect URL is missing")
      }

      window.location.assign(response.data.redirect_url)
    } catch {
      setError("接続の確認を完了できませんでした。時間をおいてもう一度お試しください。")
      setDecision(null)
    }
  }

  return (
    <main className="min-h-screen bg-primary px-4 py-8 text-text-primary sm:px-6 sm:py-12">
      <section className="mx-auto w-full max-w-2xl rounded-xl border border-border-default bg-card p-6 shadow-sm sm:p-8">
        <header>
          <div className="flex items-center gap-3">
            <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-brand text-sm font-semibold text-brand-foreground">
              R
            </span>
            <div className="min-w-0">
              <p className="text-sm font-semibold text-text-primary">ReNote</p>
              <p className="flex items-center gap-1.5 text-xs text-text-muted">
                <LockKeyhole className="h-3.5 w-3.5" />
                Secure connection
              </p>
            </div>
          </div>

          {details ? (
            <div className="mt-8">
              <p className="text-xs font-semibold uppercase tracking-wider text-text-muted">
                CONNECT
              </p>
              <h1 className="mt-3 break-words text-2xl font-semibold leading-8 text-text-primary">
                {clientName}との接続を許可しますか？
              </h1>
              <p className="mt-3 text-sm leading-6 text-text-secondary">
                許可すると、あなたが依頼した調査結果をReNoteへ安全に引き継げます。
              </p>
              {clientHost && (
                <p className="mt-2 break-all text-xs text-text-muted">接続元: {clientHost}</p>
              )}
            </div>
          ) : (
            <div className="mt-8">
              <p className="text-xs font-semibold uppercase tracking-wider text-text-muted">
                CONNECTION ERROR
              </p>
              <h1 className="mt-3 text-2xl font-semibold text-text-primary">
                接続を確認できません
              </h1>
            </div>
          )}
        </header>

        {details && (
          <div className="mt-8 grid gap-4">
            <div className="rounded-lg border border-border-default bg-primary p-4">
              <div className="flex items-start gap-3">
                <Inbox className="mt-0.5 h-4 w-4 shrink-0 text-text-secondary" />
                <div>
                  <h2 className="text-sm font-semibold text-text-primary">許可する操作</h2>
                  <ul className="mt-3 grid gap-2 text-sm leading-6 text-text-secondary">
                    <li className="flex items-start gap-2">
                      <Check className="mt-1 h-4 w-4 shrink-0 text-text-secondary" />
                      完成した調査結果を、Research Inboxの確認待ち候補として保存する
                    </li>
                    <li className="flex items-start gap-2">
                      <ShieldCheck className="mt-1 h-4 w-4 shrink-0 text-text-secondary" />
                      Memory・ドキュメント・タスクへの確定は自動で行わず、ReNoteであなたが判断する
                    </li>
                  </ul>
                </div>
              </div>
            </div>

            <div className="rounded-lg border border-border-default bg-primary p-4">
              <div className="flex items-start gap-3">
                <UserRound className="mt-0.5 h-4 w-4 shrink-0 text-text-secondary" />
                <div className="min-w-0">
                  <h2 className="text-sm font-semibold text-text-primary">共有するアカウント情報</h2>
                  <p className="mt-2 break-all text-sm text-text-secondary">{details.user.email}</p>
                  {scopes.length > 0 && (
                    <ul className="mt-3 grid gap-1 text-xs leading-5 text-text-muted">
                      {scopes.map((scope) => (
                        <li key={scope}>{SCOPE_LABELS[scope] ?? `${scope} 権限`}</li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
            </div>

            {redirectHost && (
              <p className="break-all px-1 text-xs leading-5 text-text-muted">
                確認後は {redirectHost} に戻ります。
              </p>
            )}
          </div>
        )}

        {error && (
          <p
            aria-live="polite"
            className="mt-6 rounded-lg border border-status-failed/30 bg-status-failed/10 px-4 py-3 text-sm leading-6 text-status-failed"
          >
            {error}
          </p>
        )}

        {details && (
          <div className="mt-8 flex flex-col gap-3 sm:flex-row-reverse">
            <button
              aria-busy={decision === "approve"}
              className="action-primary flex-1"
              disabled={decision !== null}
              onClick={() => void submitDecision("approve")}
              type="button"
            >
              <ActionLabel busy={decision === "approve"} pendingText="接続中…">接続を許可する</ActionLabel>
            </button>
            <button
              aria-busy={decision === "deny"}
              className="action-secondary flex-1"
              disabled={decision !== null}
              onClick={() => void submitDecision("deny")}
              type="button"
            >
              <ActionLabel busy={decision === "deny"} pendingText="処理中…">許可しない</ActionLabel>
            </button>
          </div>
        )}

        <p className="mt-6 text-center text-[11px] leading-5 text-text-muted">
          ChatGPTのサブスクリプション情報やOpenAI APIキーはReNoteへ共有されません。
        </p>
      </section>
    </main>
  )
}
