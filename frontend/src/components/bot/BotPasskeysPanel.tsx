"use client"
import { LoadingRows } from "@/components/common/LoadingRows"
import { ActionLabel, RetryLabel } from "@/components/common/ActionFeedback"
import { useCallback, useEffect, useId, useRef, useState } from "react"
import { ApiException, apiFetchForOwner } from "@/lib/api/client"
import { createLoginPath } from "@/lib/auth/redirects"
import { signOutAndRedirect } from "@/lib/auth/sign-out-client"
import { isBotRequestId } from "@/lib/bot/contracts"
import {
  createPasskey,
  getPasskey,
  PasskeyCancelledError,
  type AuthenticationOptionsJSON,
  type CreationOptionsJSON,
  type PasskeyList,
} from "@/lib/bot/passkeys"
import {
  reauthenticateForBotRegistration,
  type BotRegistrationAuthentication,
} from "@/lib/bot/passkey-reauth"
import {
  prepareBotTotp,
  verifyBotTotp,
  type BotTotpSetup,
} from "@/lib/bot/passkey-totp"
import {
  normalizeTotpCode,
  TOTP_INPUT_MAX_LENGTH,
  totpQrImageSource,
} from "@/lib/bot/passkey-totp-code"
import { PasskeyBrowserHelp, usePasskeySupport } from "./PasskeyBrowserHelp"
interface Started {
  flowId: string
  authorization: "totp" | "password" | "passkey"
  password_fallback?: boolean
  recent_login_required?: boolean
  options?: AuthenticationOptionsJSON
  expiresAt: number
}
interface Authorized {
  options: CreationOptionsJSON
  expiresAt: number
}
type Flow =
  | {
      stage: "totp"
      id: string
      startedAt: number
      setup: BotTotpSetup
      passwordFallback: boolean
    }
  | { stage: "password"; id: string; startedAt: number }
  | { stage: "authorize"; id: string; options: AuthenticationOptionsJSON }
  | { stage: "register"; id: string; options: CreationOptionsJSON }
  | {
      stage: "remove"
      id: string
      options: AuthenticationOptionsJSON
      last: boolean
      label: string
    }
export function BotPasskeysPanel({
  owner,
  returnRequest,
}: {
  owner: string
  returnRequest?: string | null
}) {
  const [data, setData] = useState<PasskeyList | null>(null),
    [loading, setLoading] = useState(true),
    [busy, setBusy] = useState(false)
  const [flow, setFlow] = useState<Flow | null>(null),
    [error, setError] = useState<string | null>(null),
    [notice, setNotice] = useState<string | null>(null)
  const operation = useRef<AbortController | null>(null),
    temporary = useRef<BotRegistrationAuthentication | null>(null),
    heading = useRef<HTMLHeadingElement | null>(null)
  const supported = usePasskeySupport(),
    passwordId = useId(),
    totpId = useId(),
    [copied, setCopied] = useState(false),
    [relogin, setRelogin] = useState(false)
  const copyPath = `/settings/bots${isBotRequestId(returnRequest) ? `?request=${returnRequest}` : ""}`
  const load = useCallback(
    async (signal: AbortSignal) => {
      try {
        const current = await apiFetchForOwner<PasskeyList>(
          "/api/v1/bot/passkeys",
          owner,
          {
            cache: "no-store",
            credentials: "omit",
            signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
          },
        )
        signal.throwIfAborted()
        setData(current)
      } catch {
        if (!signal.aborted)
          setError(
            "パスキーの設定を取得できませんでした。再取得してください。Bot接続の解除は下の一覧から行えます。",
          )
      } finally {
        if (!signal.aborted) setLoading(false)
      }
    },
    [owner],
  )
  useEffect(() => {
    const controller = new AbortController()
    void load(controller.signal)
    return () => {
      controller.abort()
      operation.current?.abort()
      operation.current = null
      temporary.current?.dispose()
      temporary.current = null
    }
  }, [load])
  useEffect(() => {
    if (flow) heading.current?.focus()
  }, [flow])
  function clearTemporary() {
    temporary.current?.dispose()
    temporary.current = null
  }
  function cancel() {
    operation.current?.abort()
    operation.current = null
    clearTemporary()
    setBusy(false)
    setFlow(null)
    setError(null)
    setNotice(
      "操作を中止しました。送信済みの変更は反映されている場合があります。「設定を再取得」で確認してください。",
    )
  }
  const post = <T,>(path: string, body: unknown, signal: AbortSignal) =>
    apiFetchForOwner<T>(`/api/v1/bot/passkeys/${path}`, owner, {
      method: "POST",
      body: JSON.stringify(body),
      cache: "no-store",
      credentials: "omit",
      signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
    })
  async function run(task: (signal: AbortSignal) => Promise<void>) {
    if (operation.current) return
    const controller = new AbortController()
    operation.current = controller
    setBusy(true)
    setError(null)
    setNotice(null)
    setRelogin(false)
    const signal = AbortSignal.any([
      controller.signal,
      AbortSignal.timeout(125000),
    ])
    try {
      await task(signal)
    } catch (error) {
      if (operation.current === controller) {
        setFlow(null)
        clearTemporary()
        const code = error instanceof ApiException ? error.error?.code : null
        if (code === "recent_login_required") setRelogin(true)
        setError(
          code === "recent_login_required"
            ? "安全のため、最初のパスキー登録はログインから10分以内に行う必要があります。「ログインし直す」から Google（またはパスワード）でログインし直してください。ログイン後はこの画面に戻ります。"
            : code === "passkey_flow_expired"
              ? "確認の有効期限（5分）が切れました。もう一度「パスキーを登録」から始めてください。認証アプリの登録が済んでいれば、次は6桁コードの入力だけで進めます。"
              : error instanceof PasskeyCancelledError
            ? "端末で確認を完了できませんでした。再試行するか、Safari・Chromeなどで開き直してください。"
            : "パスキーの設定を完了できませんでした。送信後の場合は設定を再取得して結果を確認してください。認証アプリのコード・アカウント・期限を確認してやり直せます。",
        )
      }
    } finally {
      if (operation.current === controller) {
        operation.current = null
        setBusy(false)
      }
    }
  }
  function start() {
    void run(async (signal) => {
      clearTemporary()
      const result = await post<Started>("registration/start", {}, signal)
      signal.throwIfAborted()
      if (
        result.authorization === "totp" &&
        result.recent_login_required === true &&
        result.password_fallback === true
      ) {
        // 併用: a stale sign-in cannot use TOTP, but the password re-auth is itself a fresh sign-in.
        setRelogin(true)
        setNotice(
          "ログインから10分以上たっているため、パスワードで確認します。認証アプリのコードを使う場合は「ログインし直す」から再ログインしてください。",
        )
        setFlow({ stage: "password", id: result.flowId, startedAt: Date.now() })
      } else if (result.authorization === "totp") {
        const startedAt = Date.now()
        const setup = await prepareBotTotp(owner, signal)
        signal.throwIfAborted()
        setCopied(false)
        setFlow({
          stage: "totp",
          id: result.flowId,
          startedAt,
          setup,
          passwordFallback: result.password_fallback === true,
        })
      } else if (result.authorization === "password")
        setFlow({
          stage: "password",
          id: result.flowId,
          startedAt: Date.now(),
        })
      else if (result.options)
        setFlow({
          stage: "authorize",
          id: result.flowId,
          options: result.options,
        })
      else throw new Error("Missing confirmation")
    })
  }
  // Supabase AMR timestamps are seconds; authenticate after the server's start second.
  async function waitPastStartSecond(startedAt: number, signal: AbortSignal) {
    const delay = Math.max(0, 1100 - (Date.now() - startedAt))
    if (delay)
      await new Promise<void>((resolve, reject) => {
        const id = setTimeout(resolve, delay)
        signal.addEventListener(
          "abort",
          () => {
            clearTimeout(id)
            reject(new Error("Cancelled"))
          },
          { once: true },
        )
      })
    signal.throwIfAborted()
  }
  async function totp(code: string) {
    if (flow?.stage !== "totp") return
    const current = flow
    await run(async (signal) => {
      await waitPastStartSecond(current.startedAt, signal)
      const auth = await verifyBotTotp(
        owner,
        current.setup.factorId,
        code,
        signal,
      )
      if (signal.aborted) {
        auth.dispose()
        signal.throwIfAborted()
      }
      temporary.current = auth
      const next = await auth.post<Authorized>(
        "authorize",
        { flowId: current.id },
        signal,
      )
      signal.throwIfAborted()
      setFlow({ stage: "register", id: current.id, options: next.options })
    })
  }
  function reloginToBots() {
    // Fixed same-origin path (plus a validated request id); createLoginPath re-sanitises it.
    void signOutAndRedirect(`${createLoginPath(copyPath)}&mode=login`, {
      redirectOnFailure: true,
    })
  }
  async function copySetupKey(secret: string) {
    try {
      await navigator.clipboard.writeText(secret)
      setCopied(true)
    } catch {
      setCopied(false)
      setError("コピーできませんでした。キーを選択して手動でコピーしてください。")
    }
  }
  async function password(password: string) {
    if (flow?.stage !== "password") return
    const current = flow
    await run(async (signal) => {
      await waitPastStartSecond(current.startedAt, signal)
      const auth = await reauthenticateForBotRegistration(
        owner,
        password,
        signal,
      )
      if (signal.aborted) {
        auth.dispose()
        signal.throwIfAborted()
      }
      temporary.current = auth
      const next = await auth.post<Authorized>(
        "authorize",
        { flowId: current.id },
        signal,
      )
      signal.throwIfAborted()
      setFlow({ stage: "register", id: current.id, options: next.options })
    })
  }
  function authorize() {
    if (flow?.stage !== "authorize") return
    const current = flow
    void run(async (signal) => {
      const response = await getPasskey(current.options, signal)
      signal.throwIfAborted()
      const next = await post<Authorized>(
        "registration/authorize",
        { flowId: current.id, response },
        signal,
      )
      signal.throwIfAborted()
      setFlow({ stage: "register", id: current.id, options: next.options })
    })
  }
  function register() {
    if (flow?.stage !== "register") return
    const current = flow
    void run(async (signal) => {
      const response = await createPasskey(current.options, signal)
      signal.throwIfAborted()
      const body = { flowId: current.id, response }
      if (temporary.current)
        await temporary.current.post("finish", body, signal)
      else await post("registration/finish", body, signal)
      signal.throwIfAborted()
      clearTemporary()
      setFlow(null)
      setNotice("パスキーを登録しました。登録だけではBotは接続されません。")
      await load(signal)
    })
  }
  function startRemove(id: string, label: string) {
    void run(async (signal) => {
      clearTemporary()
      const result = await post<Started>("removal/start", { keyId: id }, signal)
      signal.throwIfAborted()
      if (!result.options) throw new Error("Missing confirmation")
      setFlow({
        stage: "remove",
        id: result.flowId,
        options: result.options,
        last: data?.keys.length === 1,
        label,
      })
    })
  }
  function remove() {
    if (flow?.stage !== "remove") return
    const current = flow
    void run(async (signal) => {
      const response = await getPasskey(current.options, signal)
      signal.throwIfAborted()
      await post("removal/finish", { flowId: current.id, response }, signal)
      signal.throwIfAborted()
      setFlow(null)
      setNotice("パスキーを削除しました。既存のBot接続は解除されていません。")
      await load(signal)
    })
  }
  return (
    <section
      aria-labelledby="bot-passkey-title"
      aria-busy={loading || busy}
      className="space-y-4 rounded-xl border border-border-default bg-card p-5"
    >
      <div>
        <h2 id="bot-passkey-title" tabIndex={-1} className="scroll-mt-24 text-base font-semibold focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-brand">
          Bot用パスキー
        </h2>
        <p className="mt-2 text-sm leading-6 text-text-secondary">
          新しいBot接続を許可するときに、顔・指紋・端末のPINなどで確認します。
        </p>
      </div>
      {loading && (
        <LoadingRows label="パスキーの設定を確認しています…" rows={1} />
      )}
      {notice && (
        <p role="status" className="text-sm leading-6">
          {notice}
        </p>
      )}
      {error && (
        <div role="alert" className="space-y-3">
          <p className="text-sm leading-6">{error}</p>
        </div>
      )}
      {relogin && (
        <button
          type="button"
          disabled={busy}
          onClick={reloginToBots}
          className="action-primary"
        >
          ログインし直す
        </button>
      )}
      {(error || notice) && data && !flow && (
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            setLoading(true)
            void run((signal) => load(signal))
          }}
          className="action-secondary"
        >
          {error ? <RetryLabel /> : "設定を再取得"}
        </button>
      )}
      {!loading && !data && (
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            setLoading(true)
            setError(null)
            void run((signal) => load(signal))
          }}
          className="action-secondary"
        >
          <RetryLabel />
        </button>
      )}
      {data && !flow && (
        <>
          {data.keys.length > 0 ? (
            <ul className="divide-y divide-border-default">
              {data.keys.map((key, index) => (
                <li
                  key={key.id}
                  className="flex flex-wrap items-center justify-between gap-3 py-3"
                >
                  <div className="min-w-0">
                    <p className="text-sm font-medium">パスキー{index + 1}</p>
                    <p className="mt-1 text-sm text-text-secondary">
                      登録：
                      {new Date(key.created_at).toLocaleString("ja-JP", {
                        timeZone: "Asia/Tokyo",
                      })}
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={busy || !supported}
                    onClick={() => startRemove(key.id, `パスキー${index + 1}`)}
                    aria-label={`パスキー${index + 1}を削除`}
                    className="action-danger"
                  >
                    削除
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm leading-6">
              {data.bootstrapped
                ? "登録済みのパスキーがありません。すべて紛失・削除した場合の再登録は、現在利用できません。Bot接続の解除と通常のReNote利用はできます。"
                : "パスキーはまだ登録されていません。最初の登録には、ログインから10分以内に、認証アプリ（Google Authenticator など）の6桁コードによる確認が必要です。"}
            </p>
          )}
          {supported ? (
            data.can_add && (
              <button
                aria-busy={busy}
                type="button"
                disabled={busy}
                onClick={start}
                className="action-primary"
              >
                <ActionLabel busy={busy} pendingText="準備中…">{data.bootstrapped ? "パスキーを追加" : "パスキーを登録"}</ActionLabel>
              </button>
            )
          ) : (
            <PasskeyBrowserHelp path={copyPath} />
          )}
          {data.keys.length > 0 && (
            <p className="text-sm leading-6 text-text-secondary">
              紛失に備えて、別の端末やセキュリティキーも登録できます。すべて失うと新しいBot接続はできません。
            </p>
          )}
          {!data.can_add && data.keys.length > 0 && (
            <p className="text-sm leading-6 text-text-secondary">
              登録数の上限に達しています。有効なパスキーは5本まで、削除済みを含め20本までです。
            </p>
          )}
        </>
      )}
      {flow && (
        <div className="space-y-4 rounded-lg border border-border-default p-4">
          <h3
            ref={heading}
            tabIndex={-1}
            className="text-base font-semibold focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-brand"
          >
            {flow.stage === "totp"
              ? "認証アプリで登録を確認"
              : flow.stage === "password"
              ? "パスワードで登録を確認"
              : flow.stage === "authorize"
                ? "登録済みパスキーで追加を確認"
                : flow.stage === "register"
                  ? "新しいパスキーを登録"
                  : `${flow.label}を削除しますか？`}
          </h3>
          {flow.stage === "totp" && (
            <form
              className="space-y-4"
              onSubmit={(event) => {
                event.preventDefault()
                const form = event.currentTarget
                const value = new FormData(form).get("totp")
                const code =
                  typeof value === "string" ? normalizeTotpCode(value) : null
                if (!code) {
                  // Invalid input never consumes the one-shot flow.
                  setError("認証アプリに表示されている6桁の数字を入力してください。")
                  return
                }
                setError(null)
                form.reset()
                void totp(code)
              }}
            >
              {flow.setup.mode === "enroll" ? (
                <>
                  <p className="text-sm leading-6 text-text-secondary">
                    Google Authenticator などの認証アプリで、下のQRコードを読み取ってください。読み取れない場合は、セットアップキーをアプリに入力してください。
                  </p>
                  {totpQrImageSource(flow.setup.qrCode) && (
                    // eslint-disable-next-line @next/next/no-img-element -- Supabase returns an inline SVG data URL.
                    <img
                      src={totpQrImageSource(flow.setup.qrCode)!}
                      alt="認証アプリ登録用のQRコード"
                      width={192}
                      height={192}
                      className="h-48 w-48 rounded-lg bg-white p-2"
                    />
                  )}
                  <div className="space-y-2">
                    <p className="text-sm font-medium">セットアップキー</p>
                    <code
                      data-testid="totp-setup-key"
                      className="block break-all rounded-lg border border-border-default px-3 py-2 font-mono text-sm select-all"
                    >
                      {flow.setup.secret}
                    </code>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        flow.setup.mode === "enroll" &&
                        void copySetupKey(flow.setup.secret)
                      }
                      className="action-secondary"
                    >
                      {copied ? "コピーしました" : "キーをコピー"}
                    </button>
                  </div>
                </>
              ) : (
                <p className="text-sm leading-6 text-text-secondary">
                  認証アプリ（Google Authenticator など）に表示されている6桁のコードを入力してください。
                </p>
              )}
              <label htmlFor={totpId} className="block text-sm font-medium">
                6桁のコード
              </label>
              <input
                id={totpId}
                name="totp"
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={TOTP_INPUT_MAX_LENGTH}
                required
                disabled={busy}
                className="min-h-11 w-full rounded-lg border border-border-default bg-primary px-3 py-3 text-base tracking-widest focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
              />
              <button aria-busy={busy} type="submit" disabled={busy} className="action-primary">
                <ActionLabel busy={busy} pendingText="確認中…">コードで確認</ActionLabel>
              </button>
              {flow.passwordFallback && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    flow.stage === "totp" &&
                    setFlow({
                      stage: "password",
                      id: flow.id,
                      startedAt: flow.startedAt,
                    })
                  }
                  className="action-secondary"
                >
                  パスワードで確認する
                </button>
              )}
            </form>
          )}
          {flow.stage === "password" && (
            <form
              className="space-y-4"
              onSubmit={(event) => {
                event.preventDefault()
                const form = event.currentTarget
                const value = new FormData(form).get("password")
                form.reset()
                if (typeof value === "string") void password(value)
              }}
            >
              <p className="text-sm leading-6 text-text-secondary">
                現在のReNoteアカウントのパスワードを入力してください。確認後に端末でパスキーを作成します。
              </p>
              <label htmlFor={passwordId} className="block text-sm font-medium">
                ReNoteのパスワード
              </label>
              <input
                id={passwordId}
                name="password"
                type="password"
                autoComplete="current-password"
                required
                disabled={busy}
                className="min-h-11 w-full rounded-lg border border-border-default bg-primary px-3 py-3 text-base focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
              />
              <button aria-busy={busy} type="submit" disabled={busy} className="action-primary">
                <ActionLabel busy={busy} pendingText="確認中…">パスワードで確認</ActionLabel>
              </button>
            </form>
          )}
          {flow.stage === "authorize" && (
            <>
              <p className="text-sm leading-6 text-text-secondary">
                新しいパスキーの追加を、登録済みのパスキーで確認してください。
              </p>
              <button
                aria-busy={busy}
                type="button"
                disabled={busy}
                onClick={authorize}
                className="action-primary"
              >
                <ActionLabel busy={busy} pendingText="確認中…">登録済みパスキーで確認</ActionLabel>
              </button>
            </>
          )}
          {flow.stage === "register" && (
            <>
              <p className="text-sm leading-6 text-text-secondary">
                端末の案内に従ってパスキーを作成してください。この操作ではBotは接続されません。
              </p>
              <button
                aria-busy={busy}
                type="button"
                disabled={busy}
                onClick={register}
                className="action-primary"
              >
                <ActionLabel busy={busy} pendingText="登録中…">新しいパスキーを登録</ActionLabel>
              </button>
            </>
          )}
          {flow.stage === "remove" && (
            <>
              <p className="text-sm leading-6">
                {flow.last
                  ? "最後のパスキーです。削除すると新しいBot接続とパスキーの追加ができなくなり、元に戻せません。"
                  : "このパスキーは、新しいBot接続の確認に使えなくなります。"}
                既存のBot接続は解除されません。
              </p>
              <button
                aria-busy={busy}
                type="button"
                disabled={busy}
                onClick={remove}
                className="action-danger"
              >
                <ActionLabel busy={busy} pendingText="削除中…">パスキーで確認して削除</ActionLabel>
              </button>
            </>
          )}
          <button type="button" onClick={cancel} className="action-secondary">
            設定を中止
          </button>
        </div>
      )}
    </section>
  )
}
