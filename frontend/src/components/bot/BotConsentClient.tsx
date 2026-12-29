"use client"
import { LoadingRows } from "@/components/common/LoadingRows"
import { RetryLabel } from "@/components/common/ActionFeedback"
import Link from "next/link"
import { useCallback, useEffect, useRef, useState } from "react"
import { ApiException, apiFetchForOwner } from "@/lib/api/client"
import {
  BOT_READ_SCOPES,
  BOT_DOCUMENT_READ_SCOPES,
  BOT_REQUEST_SCOPES,
  BOT_WRITE_SCOPES,
  BOT_CONNECTION_LIFETIME_DAYS,
  BOT_SCOPE_LABELS,
  availableBotConsentScopes,
  type BotConnectionLifetimeDays,
  type BotConsentDetails,
} from "@/lib/bot/contracts"
import {
  getPasskey,
  PasskeyCancelledError,
  type AuthenticationOptionsJSON,
  type PasskeyList,
} from "@/lib/bot/passkeys"
import { PasskeyBrowserHelp, usePasskeySupport } from "./PasskeyBrowserHelp"
import { BotStyleReadDisclosure } from "./BotStyleReadDisclosure"
import { BotAccountGate } from "./BotAccountGate"

export function BotConsentClient({ requestId }: { requestId: string | null }) {
  if (!requestId)
    return (
      <main className="mx-auto max-w-xl px-4 py-8">
        <h1 className="text-xl font-semibold">
          接続リクエストを確認できません
        </h1>
        <p className="mt-4">接続元のアプリからやり直してください。</p>
        <Link
          className="action-secondary mt-4"
          href="/settings/bots"
        >
          接続一覧を確認
        </Link>
      </main>
    )
  return (
    <BotAccountGate
      confirmAccount
      returnTo={`/oauth/bot/consent?request=${requestId}`}
    >
      {(owner) => (
        <ConsentForm
          key={`${owner}:${requestId}`}
          owner={owner}
          requestId={requestId}
        />
      )}
    </BotAccountGate>
  )
}
const CONNECTION_PROGRESS = {
  preparing: "接続の確認を準備しています…",
  passkey: "端末で接続を確認しています…",
  saving: "ReNoteに接続を保存しています…",
  redirecting: "接続元に戻っています…",
} as const
function consentDiagnostic(error: unknown): string {
  if (!(error instanceof ApiException) || error.status !== 503) return ""
  const details = error.error.details
  if (!details || typeof details !== "object") return ""
  const { stage, reason } = details as { stage?: unknown; reason?: unknown }
  const stages = ["account_check", "passkey_verification", "authorization", "connection_save", "unknown"]
  const reasons = ["scope_schema", "db_permissions", "db_constraint", "db_timeout", "db_connection", "unavailable"]
  return typeof stage === "string" && stages.includes(stage) && typeof reason === "string" && reasons.includes(reason)
    ? ` 確認コード：${stage}/${reason}` : ""
}
export function ConsentForm({
  owner,
  requestId,
}: {
  owner: string
  requestId: string
}) {
  const [details, setDetails] = useState<BotConsentDetails | null>(null)
  const [selected, setSelected] = useState<string[]>([])
  const [lifetimeDays, setLifetimeDays] = useState<BotConnectionLifetimeDays>(90)
  const [loading, setLoading] = useState(true)
  const [progress, setProgress] = useState<keyof typeof CONNECTION_PROGRESS | null>(null)
  const busy = progress !== null
  const [error, setError] = useState<string | null>(null)
  const [passkeys, setPasskeys] = useState<PasskeyList | null>(null)
  const [passkeyError, setPasskeyError] = useState(false)
  const [terminal, setTerminal] = useState(false)
  const operation = useRef<AbortController | null>(null)
  const errorRef = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    if (error) errorRef.current?.focus()
  }, [error])
  const supported = usePasskeySupport()
  const settingsHref = `/settings/bots?request=${requestId}`
  const consentHref = `/oauth/bot/consent?request=${requestId}`
  const availableScopes = details ? availableBotConsentScopes(details) : []
  const canChooseWrite = availableScopes.some(scope => BOT_WRITE_SCOPES.includes(scope) || scope === "bot_requests:create")
  const load = useCallback(
    () =>
      apiFetchForOwner<BotConsentDetails>(
        `/api/v1/bot/consents/${requestId}/prepare`,
        owner,
        {
          method: "POST",
          body: "{}",
          cache: "no-store",
          credentials: "omit",
          signal: AbortSignal.timeout(15000),
        },
      )
        .then((value) => {
          setDetails(value)
          setSelected(availableBotConsentScopes(value).filter(s => BOT_READ_SCOPES.includes(s)))
        })
        .catch(() =>
          setError(
            "接続リクエストを確認できませんでした。期限切れ・別のアカウントの場合は、接続元からやり直してください。",
          ),
        )
        .finally(() => setLoading(false)),
    [owner, requestId],
  )
  const loadPasskeys = useCallback(
    async (signal: AbortSignal) => {
      try {
        const value = await apiFetchForOwner<PasskeyList>(
          "/api/v1/bot/passkeys",
          owner,
          {
            cache: "no-store",
            credentials: "omit",
            signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
          },
        )
        signal.throwIfAborted()
        setPasskeys(value)
        setPasskeyError(false)
      } catch {
        if (!signal.aborted) {
          setPasskeys(null)
          setPasskeyError(true)
        }
      }
    },
    [owner],
  )
  useEffect(() => {
    const controller = new AbortController()
    void load()
    void Promise.resolve().then(() => {
      if (!controller.signal.aborted) return loadPasskeys(controller.signal)
    })
    return () => {
      controller.abort()
      operation.current?.abort()
      operation.current = null
    }
  }, [load, loadPasskeys])
  async function decide(decision: "approve" | "deny") {
    if (!details || operation.current || terminal) return
    if (
      decision === "approve" &&
      (!supported || !passkeys?.keys.length || !selected.length ||
        selected.some(scope => !availableScopes.includes(scope)))
    )
      return
    const controller = new AbortController()
    operation.current = controller
    const signal = AbortSignal.any([
      controller.signal,
      AbortSignal.timeout(125000),
    ])
    const scopes = decision === "approve" ? [...selected] : []
    let submitted = false
    setProgress("preparing")
    setError(null)
    try {
      let response: unknown
      if (decision === "approve") {
        const confirmation = await apiFetchForOwner<{
          options: AuthenticationOptionsJSON
        }>(`/api/v1/bot/consents/${requestId}/passkey`, owner, {
          method: "POST",
          body: JSON.stringify({ nonce: details.nonce, scopes }),
          cache: "no-store",
          credentials: "omit",
          signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
        })
        signal.throwIfAborted()
        setProgress("passkey")
        response = await getPasskey(confirmation.options, signal)
        signal.throwIfAborted()
      }
      setProgress("saving")
      submitted = true
      const result = await apiFetchForOwner<{ redirectTo: string }>(
        `/api/v1/bot/consents/${requestId}/decision`,
        owner,
        {
          method: "POST",
          body: JSON.stringify({
            nonce: details.nonce,
            decision,
            scopes,
            ...(decision === "approve" ? { response, lifetime_days: lifetimeDays } : {}),
          }),
          cache: "no-store",
          credentials: "omit",
          signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
        },
      )
      signal.throwIfAborted()
      // Destination is derived by the server from the provider-validated stored request.
      setProgress("redirecting")
      window.location.assign(result.redirectTo)
    } catch (error) {
      if (operation.current === controller) {
        setTerminal(submitted)
        setError(
          submitted
            ? `接続の確認を完了できませんでした。保存結果を確認するため、接続一覧を開いてください。接続がなければ、接続元から新しく接続を始めてください。${consentDiagnostic(error)}`
            : error instanceof PasskeyCancelledError
              ? "端末で確認を完了できませんでした。接続は許可していません。再試行するか、Safari・Chromeなどで開き直してください。"
              : "パスキーを確認できませんでした。登録状態とブラウザーを確認し、再試行してください。",
        )
      }
    } finally {
      if (operation.current === controller) {
        operation.current = null
        setProgress(null)
      }
    }
  }
  const errorNotice = error && (
    <div
      role="alert"
      ref={errorRef}
      tabIndex={-1}
      className="mt-5 rounded-lg border border-border-default p-4"
    >
      <p className="text-sm leading-6">{error}</p>
      {!details && (
        <button
          type="button"
          disabled={loading}
          onClick={() => {
            setLoading(true)
            setError(null)
            void load()
          }}
          className="action-secondary mt-3"
        >
          <RetryLabel />
        </button>
      )}
    </div>
  )
  return (
    <main className="min-h-screen bg-primary px-4 py-8 text-text-primary sm:py-12">
      <section
        aria-labelledby="bot-consent-title"
        aria-busy={loading || busy}
        className="mx-auto w-full max-w-xl rounded-xl border border-border-default bg-card p-5 sm:p-8"
      >
        <p className="text-sm font-semibold">ReNote · Bot接続</p>
        <h1
          id="bot-consent-title"
          className="mt-5 break-words text-2xl font-semibold leading-8"
        >
          {details
            ? `${details.clientName}との接続を許可しますか？`
            : "接続リクエストを確認"}
        </h1>
        {loading && (
          <LoadingRows label="接続元と権限を確認しています…" rows={1} className="mt-5" />
        )}
        {!details && errorNotice}
        {details && (
          <>
            <p className="mt-4 text-sm leading-6 text-text-secondary">
              対象は本人所有のデータだけです。共有プロジェクトの参加権限は渡しません。
            </p>
            <dl className="mt-5 space-y-3 rounded-lg bg-primary p-4 text-sm">
              <div>
                <dt className="text-text-secondary">接続元</dt>
                <dd className="mt-1 break-all">
                  {details.clientDomain ?? details.clientName}
                  {!details.clientDomain && (
                    <span className="mt-2 block text-text-secondary">
                      名前は接続元の自己申告です。公式認定を示すものではありません。
                    </span>
                  )}
                </dd>
              </div>
              <div>
                <dt className="text-text-secondary">クライアントID</dt>
                <dd className="mt-1 break-all">{details.clientId}</dd>
              </div>
              <div>
                <dt className="text-text-secondary">
                  許可後の送信先: {details.redirectHost}
                </dt>
                <dd className="mt-1 break-all">{details.redirectUri}</dd>
              </div>
            </dl>
            {details.redirectIsLoopback && (
              <p className="mt-4 text-sm leading-6">
                端末内のアプリへ戻ります。自分が開始した接続か確認してください。
              </p>
            )}
            <form
              onSubmit={(event) => {
                event.preventDefault()
                void decide("approve")
              }}
              className="mt-6 space-y-6"
            >
              {([
                ["読み取り", [...BOT_READ_SCOPES, ...BOT_DOCUMENT_READ_SCOPES]],
                ["書き込み", BOT_WRITE_SCOPES],
                ["依頼", BOT_REQUEST_SCOPES],
              ] as const).map(([heading, group]) => {
                const scopes = details.scope.filter(scope => (group as readonly string[]).includes(scope))
                if (!scopes.length) return null
                return (
                  <fieldset key={heading} disabled={busy} className="space-y-2">
                    <legend className="mb-2 text-sm font-semibold">
                      {heading}
                    </legend>
                    {scopes.map((scope) => (
                      <label
                        key={scope}
                        className={`flex min-h-11 items-start gap-3 py-3 text-sm leading-6 ${availableScopes.includes(scope) ? "cursor-pointer" : "cursor-not-allowed text-text-secondary"}`}
                      >
                        <input
                          type="checkbox"
                          name="scopes"
                          value={scope}
                          checked={selected.includes(scope)}
                          disabled={busy || terminal || !availableScopes.includes(scope)}
                          onChange={(event) => {
                            if (!availableScopes.includes(scope)) return
                            setSelected((current) =>
                              event.target.checked
                                ? [...current, scope]
                                : current.filter((s) => s !== scope),
                            )
                          }}
                          className="mt-1 h-4 w-4 shrink-0 accent-brand focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
                        />
                        <span>
                          {BOT_SCOPE_LABELS[scope] ?? scope}
                          {scope === "documents:read" && (
                            <span className="block text-text-secondary">本人所有の下書き本文も対象です。別のBot接続が作成したものも読めます。</span>
                          )}
                          {scope === "context:read" && (
                            <span className="block text-text-secondary">自分のタスクや同じスペースのドキュメント、メモ、下書き、スタイルノートから関連箇所を渡します。依頼を読む権限も許可すると、この接続宛ての依頼に自分で添付した参考資料も対象です。保護中の資料は渡しません。</span>
                          )}
                          <BotStyleReadDisclosure scope={scope} />
                          {scope === "documents:append" && (
                            <span className="block text-text-secondary">本人の下書きシートの末尾に行を足し、下書きドキュメントの末尾に見出し付きで追記します。既存の内容の書き換え・削除、公開はしません。追記先の列や最新の状態を確認するため、本文の読み取りも一緒に選んでください。</span>
                          )}
                          {scope === "bot_requests:create" && (
                            <span className="block text-text-secondary">本人が固定したMuse担当へ、選んだ作業・ドキュメントの依頼を保存します。Botによるタイトル・本文の自動添付はできません。本文は受信側に読み取りの許可がある場合だけ取得します。自動起動は行わず、保存は完了ではありません。</span>
                          )}
                          {scope === "bot_requests:read" && (
                            <span className="block text-text-secondary">
                              この接続宛ての依頼を読みます。本人が画面で添付したドキュメントの本文を含む場合があり、1件だけに限定されません。
                            </span>
                          )}
                          {!availableScopes.includes(scope) && (
                            <span className="block text-text-secondary">
                              今回は、この権限を許可できません。
                            </span>
                          )}
                        </span>
                      </label>
                    ))}
                  </fieldset>
                )
              })}
              {availableScopes.length === 0 && (
                <p role="status" className="text-sm leading-6 text-text-secondary">
                  {Array.isArray(details.availableScopes)
                    ? "現在、許可できる権限がありません。接続元からやり直すか、「許可しない」で終了してください。"
                    : "許可できる権限を確認できませんでした。接続元からやり直すか、「許可しない」で終了してください。"}
                </p>
              )}
              <fieldset disabled={busy || terminal} className="space-y-2">
                <legend className="text-sm font-semibold">この接続の有効期限</legend>
                <p className="text-sm leading-6 text-text-secondary">新しい接続の期限です。既定は90日です。許可したあとに、この期限を延ばしたり短くしたりはできません。</p>
                {BOT_CONNECTION_LIFETIME_DAYS.map(days => (
                  <label key={days} className="flex min-h-11 cursor-pointer items-center gap-3 py-2 text-sm">
                    <input
                      type="radio"
                      name="connection-lifetime"
                      value={days}
                      checked={lifetimeDays === days}
                      disabled={busy || terminal}
                      onChange={() => setLifetimeDays(days)}
                      className="h-4 w-4 shrink-0 accent-brand focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
                    />
                    <span>{days}日{days === 90 ? "（既定）" : ""}</span>
                  </label>
                ))}
              </fieldset>
              {canChooseWrite && (
                <section aria-labelledby="bot-write-disclosure" className="space-y-3 rounded-lg border border-border-default p-4 text-sm leading-6">
                  <h2 id="bot-write-disclosure" className="font-semibold">書き込みと監査記録</h2>
                  <p>選択した書き込みだけを許可します。下書きは公開されず、作業は未着手・進行中の間だけ変更できます。担当への依頼保存も、公開や承認の許可にはなりません。</p>
                  <p>下書き作成・作業の状態変更が成功した場合は、操作の種類・対象・接続・時刻などを監査記録として保存します。依頼の内容・作成接続・時刻は依頼履歴に保存します。監査記録にはタイトル・本文・メールアドレス・認証トークンを保存しません。</p>
                  <p>監査記録は記録時点から365日を基準に日次削除します。処理待ちや障害で遅れる場合があります。</p>
                  <p>退会時はアカウントへの直接参照を外しますが、操作記録や一部の識別情報は保持期間に従って残り、個人情報として管理します。バックアップは別管理です。</p>
                  <Link href="/privacy" target="_blank" rel="noopener noreferrer" prefetch={false} className="action-secondary underline">
                    プライバシーポリシー（別タブ）
                  </Link>
                </section>
              )}
              <p className="text-sm leading-6 text-text-secondary">
                許可したデータは接続先のサービスで処理されます。設定からいつでも解除できますが、接続先が取得済みのデータは回収できません。作業の完了・承認・公開・削除・共有は許可しません。
              </p>
              {!supported && <PasskeyBrowserHelp path={consentHref} />}
              {passkeyError && (
                <div role="alert" className="space-y-3 text-sm leading-6">
                  <p>登録済みパスキーを確認できませんでした。</p>
                  <button
                    type="button"
                    disabled={busy}
                    className="action-secondary"
                    onClick={() =>
                      void loadPasskeys(new AbortController().signal)
                    }
                  >
                    <RetryLabel />
                  </button>
                </div>
              )}
              {passkeys && passkeys.keys.length === 0 && (
                <div className="space-y-3 rounded-lg border border-border-default p-4">
                  <p className="text-sm leading-6">
                    {passkeys.bootstrapped
                      ? "登録済みのパスキーがありません。すべて紛失・削除した場合の再登録は、現在利用できません。"
                      : "Botを接続するにはパスキーの登録が必要です。登録後はこの画面へ戻り、接続する内容を確認してください。登録だけではBotは接続されません。"}
                  </p>
                  {!passkeys.bootstrapped && (
                    <Link
                      href={settingsHref}
                      prefetch={false}
                      className="action-primary"
                    >
                      パスキーを登録
                    </Link>
                  )}
                </div>
              )}
              {errorNotice}
              {progress && (
                <p role="status" className="text-sm leading-6 text-text-secondary">
                  {CONNECTION_PROGRESS[progress]}
                </p>
              )}
              <div className="grid gap-3 sm:grid-cols-2">
                <button
                  type="submit"
                  disabled={
                    busy ||
                    terminal ||
                    !selected.length ||
                    !supported ||
                    !passkeys?.keys.length
                  }
                  className="action-primary"
                >
                  {progress ? CONNECTION_PROGRESS[progress] : "パスキーで確認して接続"}
                </button>
                <button
                  type="button"
                  disabled={busy || terminal}
                  onClick={() => void decide("deny")}
                  className="action-secondary"
                >
                  許可しない
                </button>
              </div>
            </form>
          </>
        )}
        <Link
          href={settingsHref}
          prefetch={false}
          className="action-secondary mt-6 underline"
        >
          接続一覧を確認
        </Link>
      </section>
    </main>
  )
}
