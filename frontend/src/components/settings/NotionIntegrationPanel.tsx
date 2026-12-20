"use client"

import { useEffect, useState } from "react"
import { Loader2, RefreshCw, Unplug } from "lucide-react"
import {
  connectNotion,
  disconnectNotion,
  fetchNotionConnection,
  startNotionOAuth,
  syncNotionNow,
  updateNotionConnection,
} from "@/lib/api/notion-integration"
import { ApiException } from "@/lib/api/client"
import { isNotionTokenConnectEnabled } from "@/lib/launch-flags"
import type { NotionConnection } from "@/types/notion-integration"

function notionErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof ApiException) return error.message
  return fallback
}

export function NotionIntegrationPanel() {
  const tokenConnectionEnabled = isNotionTokenConnectEnabled()
  const [connection, setConnection] = useState<NotionConnection | null>(null)
  const [accessTokenDraft, setAccessTokenDraft] = useState("")
  const [databaseIdDraft, setDatabaseIdDraft] = useState("")
  const [syncEnabledDraft, setSyncEnabledDraft] = useState(false)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [syncing, setSyncing] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let active = true

    fetchNotionConnection()
      .then((value) => {
        if (!active) return
        setConnection(value)
        setDatabaseIdDraft(value.database_id ?? "")
        setSyncEnabledDraft(value.sync_enabled)
      })
      .catch((fetchError: unknown) => {
        if (!active) return
        console.error("[settings] failed to fetch notion connection", fetchError)
        setError("Notion 接続状態を取得できませんでした")
      })
      .finally(() => {
        if (active) setLoading(false)
      })

    return () => {
      active = false
    }
  }, [])

  const handleConnectWithToken = async () => {
    setSaving(true)
    setError(null)
    setMessage(null)

    try {
      const updated = await connectNotion({
        access_token: accessTokenDraft.trim(),
        database_id: databaseIdDraft.trim() || undefined,
        sync_enabled: syncEnabledDraft,
      })
      setConnection(updated)
      setAccessTokenDraft("")
      setDatabaseIdDraft(updated.database_id ?? "")
      setMessage("Notion を接続しました")
    } catch (connectError: unknown) {
      console.error("[settings] failed to connect notion", connectError)
      setError(notionErrorMessage(connectError, "Notion 接続に失敗しました"))
    } finally {
      setSaving(false)
    }
  }

  const handleOAuthConnect = async () => {
    setSaving(true)
    setError(null)

    try {
      const oauth = await startNotionOAuth()
      window.location.href = oauth.authorization_url
    } catch (oauthError: unknown) {
      console.error("[settings] failed to start notion oauth", oauthError)
      setError("Notion OAuth を開始できませんでした（env 未設定の場合は token 接続を使ってください）")
      setSaving(false)
    }
  }

  const handleSaveSettings = async () => {
    if (!connection?.connected) return

    setSaving(true)
    setError(null)
    setMessage(null)

    try {
      const updated = await updateNotionConnection({
        database_id: databaseIdDraft.trim() || undefined,
        sync_enabled: syncEnabledDraft,
      })
      setConnection(updated)
      setDatabaseIdDraft(updated.database_id ?? "")
      setMessage("Notion 設定を保存しました")
    } catch (updateError: unknown) {
      console.error("[settings] failed to update notion connection", updateError)
      setError(notionErrorMessage(updateError, "Notion 設定の保存に失敗しました"))
    } finally {
      setSaving(false)
    }
  }

  const handleSyncNow = async () => {
    setSyncing(true)
    setError(null)
    setMessage(null)

    try {
      const result = await syncNotionNow()
      setConnection(result.notion_connection)
      setDatabaseIdDraft(result.notion_connection.database_id ?? "")
      const truncatedNote =
        result.truncated_count > 0 ? ` / block 上限打切り ${result.truncated_count}ページ` : ""
      setMessage(
        `同期完了: ${result.synced_count}件（新規 ${result.created_count} / 更新 ${result.updated_count} / スキップ ${result.skipped_count}）${truncatedNote}`,
      )
    } catch (syncError: unknown) {
      console.error("[settings] failed to sync notion", syncError)
      setError(notionErrorMessage(syncError, "Notion 同期に失敗しました"))
    } finally {
      setSyncing(false)
    }
  }

  const handleDisconnect = async () => {
    setSaving(true)
    setError(null)
    setMessage(null)

    try {
      const updated = await disconnectNotion()
      setConnection(updated)
      setDatabaseIdDraft("")
      setSyncEnabledDraft(false)
      setMessage("Notion 接続を解除しました")
    } catch (disconnectError: unknown) {
      console.error("[settings] failed to disconnect notion", disconnectError)
      setError("Notion 接続解除に失敗しました")
    } finally {
      setSaving(false)
    }
  }

  if (loading) {
    return (
      <section className="scroll-mt-6 rounded-md border border-border-default bg-card p-4" id="settings-notion">
        <div className="flex items-center gap-2 text-sm text-text-secondary">
          <Loader2 aria-hidden className="h-4 w-4 animate-spin" />
          Notion 接続状態を読み込み中...
        </div>
      </section>
    )
  }

  return (
    <section className="scroll-mt-6 rounded-md border border-border-default bg-card p-4" id="settings-notion">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-text-primary">Notion 連携</h2>
          <p className="mt-1 text-xs leading-5 text-text-muted">
            指定 Database を ReNoteのドキュメントへ自動同期します（Phase 1: 単一 Database / 手動 sync）。
          </p>
        </div>
        {connection?.connected && (
          <span className="inline-flex rounded-md bg-status-success/10 px-3 py-2 text-xs font-semibold text-status-success">
            接続済み{connection.workspace_name ? `: ${connection.workspace_name}` : ""}
          </span>
        )}
      </div>

      {!connection?.connected ? (
        <div className="mt-4 space-y-3">
          {tokenConnectionEnabled ? (
            <>
              <label className="block">
                <span className="text-xs font-semibold text-text-muted">Integration token（dev）</span>
                <input
                  className="mt-2 h-10 w-full rounded-md border border-border-default bg-primary px-3 text-sm text-text-primary outline-none transition-colors placeholder:text-text-muted focus:border-brand"
                  onChange={(event) => setAccessTokenDraft(event.target.value)}
                  placeholder="secret_..."
                  type="password"
                  value={accessTokenDraft}
                />
              </label>
              <label className="block">
                <span className="text-xs font-semibold text-text-muted">Database ID</span>
                <input
                  className="mt-2 h-10 w-full rounded-md border border-border-default bg-primary px-3 text-sm text-text-primary outline-none transition-colors placeholder:text-text-muted focus:border-brand"
                  onChange={(event) => setDatabaseIdDraft(event.target.value)}
                  placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
                  type="text"
                  value={databaseIdDraft}
                />
                <span className="mt-2 block text-xs leading-5 text-text-muted">
                  Page URL の ID でも可。接続時に Database ID へ自動解決します。
                </span>
              </label>
              <label className="flex items-center justify-between gap-4 rounded-md border border-border-default bg-primary px-3 py-3">
                <span className="text-sm font-semibold text-text-primary">同期を有効化</span>
                <input
                  checked={syncEnabledDraft}
                  className="h-4 w-4 accent-brand"
                  onChange={(event) => setSyncEnabledDraft(event.target.checked)}
                  type="checkbox"
                />
              </label>
            </>
          ) : (
            <p className="text-xs leading-5 text-text-secondary">
              Notionで連携を承認した後、同期するDatabaseを選びます。
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            {tokenConnectionEnabled ? (
              <button
                className="inline-flex h-9 items-center gap-2 rounded-md bg-brand px-3 text-xs font-semibold text-brand-foreground transition-colors hover:bg-brand-hover disabled:cursor-not-allowed disabled:opacity-60"
                disabled={saving || !accessTokenDraft.trim()}
                onClick={() => void handleConnectWithToken()}
                type="button"
              >
                {saving ? <Loader2 aria-hidden className="h-3.5 w-3.5 animate-spin" /> : null}
                Token で接続
              </button>
            ) : null}
            <button
              className={`inline-flex h-9 items-center gap-2 rounded-md px-3 text-xs font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${
                tokenConnectionEnabled
                  ? "border border-border-default text-text-secondary hover:bg-hover"
                  : "bg-brand text-brand-foreground hover:bg-brand-hover"
              }`}
              disabled={saving}
              onClick={() => void handleOAuthConnect()}
              type="button"
            >
              {!tokenConnectionEnabled && saving ? (
                <Loader2 aria-hidden className="h-3.5 w-3.5 animate-spin" />
              ) : null}
              {tokenConnectionEnabled ? "OAuth で接続" : "Notionと接続"}
            </button>
          </div>
        </div>
      ) : (
        <div className="mt-4 space-y-3">
          <label className="block">
            <span className="text-xs font-semibold text-text-muted">Database ID</span>
            <input
              className="mt-2 h-10 w-full rounded-md border border-border-default bg-primary px-3 text-sm text-text-primary outline-none transition-colors placeholder:text-text-muted focus:border-brand"
              onChange={(event) => setDatabaseIdDraft(event.target.value)}
              placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
              type="text"
              value={databaseIdDraft}
            />
            <span className="mt-2 block text-xs leading-5 text-text-muted">
              Page URL の ID でも可。保存時に Database ID へ自動解決します（DB 行の ID または Page 内の Database）。
            </span>
          </label>
          <label className="flex items-center justify-between gap-4 rounded-md border border-border-default bg-primary px-3 py-3">
            <span>
              <span className="block text-sm font-semibold text-text-primary">自動同期を有効化</span>
              <span className="mt-1 block text-xs leading-5 text-text-muted">
                ON にすると手動 sync と将来のポーリング対象になります
              </span>
            </span>
            <input
              checked={syncEnabledDraft}
              className="h-4 w-4 accent-brand"
              onChange={(event) => setSyncEnabledDraft(event.target.checked)}
              type="checkbox"
            />
          </label>
          {connection.last_synced_at && (
            <p className="text-xs text-text-secondary">
              最終同期: {new Date(connection.last_synced_at).toLocaleString("ja-JP")}
            </p>
          )}
          {connection.last_sync_error && (
            <p className="text-xs font-semibold text-status-failed">{connection.last_sync_error}</p>
          )}
          <div className="flex flex-wrap gap-2">
            <button
              className="inline-flex h-9 items-center gap-2 rounded-md bg-brand px-3 text-xs font-semibold text-brand-foreground transition-colors hover:bg-brand-hover disabled:cursor-not-allowed disabled:opacity-60"
              disabled={saving}
              onClick={() => void handleSaveSettings()}
              type="button"
            >
              設定を保存
            </button>
            <button
              className="inline-flex h-9 items-center gap-2 rounded-md border border-border-default px-3 text-xs font-semibold text-text-secondary transition-colors hover:bg-hover disabled:cursor-not-allowed disabled:opacity-60"
              disabled={syncing || !syncEnabledDraft || !databaseIdDraft.trim()}
              onClick={() => void handleSyncNow()}
              type="button"
            >
              {syncing ? (
                <Loader2 aria-hidden className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <RefreshCw aria-hidden className="h-3.5 w-3.5" />
              )}
              今すぐ同期
            </button>
            <button
              className="inline-flex h-9 items-center gap-2 rounded-md border border-border-default px-3 text-xs font-semibold text-text-secondary transition-colors hover:bg-hover disabled:cursor-not-allowed disabled:opacity-60"
              disabled={saving}
              onClick={() => void handleDisconnect()}
              type="button"
            >
              <Unplug aria-hidden className="h-3.5 w-3.5" />
              接続解除
            </button>
          </div>
        </div>
      )}

      {message && (
        <p className="mt-3 text-xs font-semibold text-status-success">{message}</p>
      )}
      {error && (
        <p className="mt-3 text-xs font-semibold text-status-failed">{error}</p>
      )}
    </section>
  )
}
