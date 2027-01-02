"use client"
import { LoadingRows } from "@/components/common/LoadingRows"
import { ActionLabel, RetryLabel } from "@/components/common/ActionFeedback"
import { useCallback, useEffect, useId, useState } from "react"
import { ChevronDown } from "lucide-react"
import { ApiException, apiFetchForOwner } from "@/lib/api/client"
import { useConfirmDialog } from "@/components/common/ConfirmDialogProvider"
import { botConnectionDisplayCode } from "@/lib/bot/connection-labels"
import {
  BOT_SCOPE_LABELS,
  connectionExpiryPhase,
  type BotConnection,
} from "@/lib/bot/contracts"
import { BotStyleReadDisclosure } from "./BotStyleReadDisclosure"
import { BotStyleSettings } from "./BotStyleSettings"
import { BotPasskeysPanel } from "./BotPasskeysPanel"
import { BotAccountGate } from "./BotAccountGate"
import { BotConnectGuide } from "./BotConnectGuide"
export function BotConnectionsPanel({
  requestId,
}: {
  requestId?: string | null
}) {
  return (
    <BotAccountGate>
      {(owner) => (
        <div className="space-y-6">
          <Connections key={owner} owner={owner} />
          <BotStyleSettings key={`style:${owner}`} owner={owner} />
          <BotConnectGuide />
          <BotPasskeysPanel owner={owner} returnRequest={requestId} />
        </div>
      )}
    </BotAccountGate>
  )
}
export function Connections({ owner }: { owner: string }) {
  const [connections, setConnections] = useState<BotConnection[] | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [unavailable, setUnavailable] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [truncated, setTruncated] = useState(false)
  const [historyOpen, setHistoryOpen] = useState(false)
  const historyId = useId()
  const confirm = useConfirmDialog()
  const active = connections?.filter(connection => connection.status === "active")
  const history = connections?.filter(connection => connection.status !== "active") ?? []
  const connectionIds = connections?.map(connection => connection.id) ?? []
  const displayCode = (connection: BotConnection) => botConnectionDisplayCode(connection.id, connectionIds)
  const load = useCallback(
    () =>
      apiFetchForOwner<{ connections: BotConnection[]; truncated: boolean }>(
        "/api/v1/bot/connections",
        owner,
        {
          cache: "no-store",
          credentials: "omit",
          signal: AbortSignal.timeout(15000),
        },
      )
        .then((data) => {
          setConnections(data.connections)
          setTruncated(data.truncated)
        })
        .catch((error: unknown) => {
          if (
            error instanceof ApiException &&
            error.error.code === "bot_disabled"
          ) {
            setUnavailable(true)
            setConnections(null)
            setError(null)
          } else {
            setError(
              "Bot接続を取得できませんでした。時間をおいて再試行してください。",
            )
          }
        })
        .finally(() => setLoading(false)),
    [owner],
  )
  useEffect(() => {
    void load()
  }, [load])
  async function revoke(connection: BotConnection) {
    if (busy) return
    if (
      !(await confirm({
        title: `「${connection.client_name || "名称未設定"}」（照合コード ${displayCode(connection)}）との接続を解除しますか？`,
        description:
          "以後のアクセスを拒否します。接続先が取得済みのデータは回収できません。",
        confirmLabel: "接続を解除",
      }))
    )
      return
    setBusy(connection.id)
    setError(null)
    setNotice(null)
    try {
      const result = await apiFetchForOwner<{
        revoked: boolean
        provider_cleanup_pending: boolean
      }>(`/api/v1/bot/connections/${connection.id}/revoke`, owner, {
        method: "POST",
        body: "{}",
        cache: "no-store",
        credentials: "omit",
        signal: AbortSignal.timeout(15000),
      })
      setNotice(
        result.provider_cleanup_pending
          ? "接続を解除しました。アクセスは拒否済みです。接続先の認証情報の削除は自動で再試行します。"
          : "接続を解除しました。",
      )
      // 接続中が優先されるため、履歴が1件でもあれば接続中はすべて取得済み。
      if (truncated && history.length === 0) {
        setConnections(null)
        setTruncated(false)
        setLoading(true)
        await load()
        return
      }
      setConnections(
        (current) =>
          current?.map((item) =>
            item.id === connection.id ? { ...item, status: "revoked" } : item,
          ) ?? null,
      )
    } catch (error) {
      if (
        error instanceof ApiException &&
        error.error.code === "bot_disabled"
      ) {
        setUnavailable(true)
        setConnections(null)
        setError(null)
      } else {
        setError("接続解除を確認できませんでした。再試行してください。")
      }
    } finally {
      setBusy(null)
    }
  }
  if (unavailable) {
    return (
      <section>
        <p role="status" className="text-sm leading-6 text-text-secondary">
          Bot接続は準備中です。公開までお待ちください。
        </p>
      </section>
    )
  }
  function renderConnection(connection: BotConnection) {
    const expiry = connectionExpiryPhase(connection)
    return (
      <article
        key={connection.id}
        className="space-y-4 rounded-xl border border-border-default bg-card p-5"
      >
        <div>
          <h3 className="break-all text-base font-semibold">
            {connection.client_name || "名称未設定"}
          </h3>
          <p className="mt-1 text-sm text-text-secondary">
            接続名は自己申告です。公式認定を示すものではありません。
          </p>
          <p className="mt-2 text-sm font-medium text-text-primary">
            {connection.status === "active" ? "接続中" : connection.status === "revoked" ? "未接続" : "要対応"}
          </p>
          {connection.status === "revoked" && <p className="mt-2 text-sm leading-6 text-text-secondary">解除済みです。もう一度使う場合は、接続先のアプリから認証をやり直してください。</p>}
          {expiry === "expired" && (
            <div className="mt-3 space-y-3 rounded-lg border border-border-default p-4">
              <p className="text-sm leading-6 text-text-primary">
                この接続の有効期限が切れました。Botアプリから接続し直してください。これまでの依頼は新しい接続へ移りません。新しい依頼では、依頼画面で使うBotを選んでください。
              </p>
              <a href="#bot-connect-guide" className="action-secondary">接続の手順を見る</a>
            </div>
          )}
          {expiry === "soon" && (
            <p className="mt-3 text-sm leading-6 text-text-secondary">この接続の有効期限が近づいています。切れる前に、Botアプリから接続し直してください。</p>
          )}
        </div>
        <div className="space-y-2">
          <h4 className="text-sm font-medium text-text-primary">できること</h4>
          <ul className="space-y-2 text-sm text-text-secondary">
            {connection.scopes.map((scope) => (
              <li key={scope}>{BOT_SCOPE_LABELS[scope] ?? "内容を確認できない権限"}<BotStyleReadDisclosure scope={scope} /></li>
            ))}
          </ul>
        </div>
        <dl className="grid gap-2 text-sm text-text-secondary">
          <div>
            <dt className="inline">接続日時: </dt>
            <dd className="inline">{new Date(connection.authorized_at).toLocaleString("ja-JP")}</dd>
          </div>
          <div>
            <dt className="inline">有効期限: </dt>
            <dd className="inline">{new Date(connection.expires_at).toLocaleString("ja-JP")}</dd>
          </div>
        </dl>
        <details className="text-sm text-text-secondary">
          <summary className="flex min-h-11 cursor-pointer items-center">接続の詳細</summary>
          {connection.redirect_host && <p className="mb-3 break-all">接続先: {connection.redirect_host}</p>}
          <p className="break-all">照合コード: <span className="font-mono">{displayCode(connection)}</span></p>
        </details>
        {connection.status === "active" && (
          <button
            aria-busy={busy === connection.id}
            type="button"
            disabled={Boolean(busy)}
            onClick={() => void revoke(connection)}
            aria-label={busy === connection.id ? "解除中…" : `照合コード ${displayCode(connection)} の接続を解除`}
            className="action-danger"
          >
            <ActionLabel busy={busy === connection.id} pendingText="解除中…">接続を解除</ActionLabel>
          </button>
        )}
      </article>
    )
  }

  return (
    <section aria-busy={loading || Boolean(busy)} className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-base font-semibold text-text-primary">Bot接続</h2>
        <a href="#bot-connect-guide" className="action-secondary">接続の追加・再接続</a>
      </div>
      <p className="text-sm leading-6 text-text-secondary">
        あなたが許可したBot接続です。解除後も、接続先が取得済みのデータは回収できません。解除前に始まった読み取りは完了する場合があります。
      </p>
      {loading && (
        <LoadingRows label="Bot接続を確認しています…" />
      )}
      {notice && (
        <p
          role="status"
          className="rounded-lg border border-border-default p-4 text-sm leading-6"
        >
          {notice}
        </p>
      )}
      {error && (
        <div
          role="alert"
          className="rounded-lg border border-border-default p-4"
        >
          <p className="text-sm leading-6">{error}</p>
          <button
            type="button"
            onClick={() => {
              setLoading(true)
              setError(null)
              void load()
            }}
            disabled={loading || Boolean(busy)}
            className="action-secondary mt-3"
          >
            <RetryLabel />
          </button>
        </div>
      )}
      {active?.length === 0 && (
        <p className="rounded-lg border border-border-default p-5 text-sm text-text-secondary">
          接続しているBotはありません。対応するアプリからReNoteへの接続を開始できます。
        </p>
      )}
      {active?.map(renderConnection)}
      {history.length > 0 && (
        <div className="space-y-3">
          <button
            type="button"
            aria-expanded={historyOpen}
            aria-controls={historyId}
            onClick={() => setHistoryOpen(open => !open)}
            className="flex min-h-11 w-full items-center justify-between gap-2 rounded-lg px-2 text-sm font-medium text-text-secondary hover:bg-hover focus-visible:outline-2 focus-visible:outline-brand"
          >
            過去の接続
            <ChevronDown aria-hidden className={historyOpen ? "size-4 rotate-180" : "size-4"} />
          </button>
          <div id={historyId} hidden={!historyOpen} className="space-y-5">
            {historyOpen && history.map(renderConnection)}
          </div>
        </div>
      )}
      {truncated && (!history.length || historyOpen) && (
        <p className="text-sm text-text-secondary">
          接続中を優先し、最大50件まで表示しています。
        </p>
      )}
    </section>
  )
}
