"use client"

import { useCallback, useEffect, useState } from "react"
import { Bell, BellOff } from "lucide-react"
import {
  fetchPushSubscriptions,
  sendTestPushNotification,
} from "@/lib/api/push-subscriptions"
import {
  PushPermissionDeniedError,
  currentPushSubscription,
  isPushSupported,
  subscribeToPushNotifications,
  unsubscribeFromPushNotifications,
  vapidPublicKey,
} from "@/lib/push/subscribe"
import { withTimeout } from "@/lib/async/with-timeout"
import { isIOS, isStandalone } from "@/lib/pwa/use-install-prompt"

const PUSH_REQUEST_TIMEOUT_MS = 15000

type PanelState =
  | { status: "loading" }
  | { status: "unsupported" }
  | { status: "unconfigured" }
  | { status: "error" }
  | {
      status: "ready"
      permission: NotificationPermission
      subscribed: boolean
      serverConfigured: boolean
    }

export function PushNotificationSettings() {
  const [panel, setPanel] = useState<PanelState>({ status: "loading" })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [info, setInfo] = useState<string | null>(null)

  const refresh = useCallback(async () => {
    setPanel({ status: "loading" })
    if (!isPushSupported()) {
      setPanel({ status: "unsupported" })
      return
    }
    if (!vapidPublicKey()) {
      setPanel({ status: "unconfigured" })
      return
    }
    try {
      const [{ subscriptions, configured }, subscription] = await withTimeout(
        Promise.all([fetchPushSubscriptions(), currentPushSubscription()]),
        PUSH_REQUEST_TIMEOUT_MS,
      )
      const subscribed =
        subscription !== null &&
        subscriptions.some((entry) => entry.endpoint === subscription.endpoint)
      setPanel({
        status: "ready",
        permission: Notification.permission,
        subscribed,
        serverConfigured: configured,
      })
    } catch {
      setPanel({ status: "error" })
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    void Promise.resolve().then(() => {
      if (!cancelled) void refresh()
    })
    return () => {
      cancelled = true
    }
  }, [refresh])

  const handleSubscribe = async () => {
    setBusy(true)
    setError(null)
    setInfo(null)
    try {
      await withTimeout(subscribeToPushNotifications(), PUSH_REQUEST_TIMEOUT_MS)
      setInfo("プッシュ通知を有効にしました")
    } catch (subscribeError) {
      if (subscribeError instanceof PushPermissionDeniedError) {
        setError(subscribeError.message)
      } else {
        setError("通知を有効にできませんでした。時間をおいて再度お試しください")
      }
    } finally {
      setBusy(false)
      void refresh()
    }
  }

  const handleUnsubscribe = async () => {
    setBusy(true)
    setError(null)
    setInfo(null)
    try {
      await withTimeout(unsubscribeFromPushNotifications(), PUSH_REQUEST_TIMEOUT_MS)
      setInfo("プッシュ通知をオフにしました")
    } catch {
      setError("通知をオフにできませんでした。時間をおいて再度お試しください")
    } finally {
      setBusy(false)
      void refresh()
    }
  }

  const handleTest = async () => {
    setBusy(true)
    setError(null)
    setInfo(null)
    try {
      const result = await withTimeout(
        sendTestPushNotification(),
        PUSH_REQUEST_TIMEOUT_MS,
      )
      if (result.delivered > 0) {
        setInfo("テスト通知を送信しました。届かない場合はブラウザの通知設定を確認してください")
      } else {
        setError("テスト通知を送信できませんでした。サーバー設定を確認してください")
      }
    } catch {
      setError("テスト通知を送信できませんでした。サーバー設定を確認してください")
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="scroll-mt-28 rounded-md border border-border-default bg-card p-4" id="settings-notifications">
      <div className="flex items-center gap-2">
        <Bell aria-hidden className="h-4 w-4 text-brand" />
        <h2 className="text-sm font-semibold text-text-primary">プッシュ通知</h2>
      </div>
      <p className="mt-2 text-xs leading-5 text-text-muted">
        予定やタスクのリマインドを、このブラウザの通知で受け取ります。
      </p>

      {error && (
        <p className="mt-3 rounded-md border border-status-failed/30 bg-status-failed/10 px-3 py-2 text-xs leading-5 text-status-failed">
          {error}
        </p>
      )}
      {info && (
        <p className="mt-3 rounded-md border border-border-default bg-primary px-3 py-2 text-xs leading-5 text-text-secondary">
          {info}
        </p>
      )}

      <div className="mt-3">
        {panel.status === "loading" && (
          <p className="text-xs text-text-muted">通知の状態を確認しています…</p>
        )}

        {panel.status === "unsupported" && (
          <p className="text-xs leading-5 text-text-muted">
            {isIOS() && !isStandalone()
              ? "通知はホーム画面に追加したアプリで使えます。設定の「アプリとして使う」から追加してください。"
              : "このブラウザはプッシュ通知に対応していません。Chrome や Edge など対応ブラウザで開いてください。"}
          </p>
        )}

        {panel.status === "unconfigured" && (
          <p className="text-xs leading-5 text-text-muted">
            プッシュ通知は現在設定されていません。運営が VAPID キーを設定すると利用できます。
          </p>
        )}

        {panel.status === "error" && (
          <div className="space-y-2">
            <p className="text-xs leading-5 text-text-muted">
              通知の状態を確認できませんでした。時間をおいて再度お試しください。
            </p>
            <button
              className="inline-flex h-9 items-center rounded-md border border-border-default px-3 text-xs font-semibold text-text-secondary transition-colors hover:bg-hover hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
              onClick={() => void refresh()}
              type="button"
            >
              再試行する
            </button>
          </div>
        )}

        {panel.status === "ready" && (
          <div className="space-y-3">
            {panel.permission === "denied" ? (
              <p className="rounded-md border border-border-default bg-primary px-3 py-2 text-xs leading-5 text-text-muted">
                ブラウザの設定で通知がブロックされています。アドレスバー左の鍵／情報アイコン
                →「サイトの設定」→「通知」を「許可」に変更してから、再度お試しください。
              </p>
            ) : null}

            <div className="flex flex-wrap items-center gap-2">
              {panel.subscribed ? (
                <>
                  <span className="inline-flex items-center gap-1 rounded-full bg-brand-muted px-3 py-1 text-xs font-semibold text-brand">
                    <Bell aria-hidden className="h-3.5 w-3.5" />
                    このブラウザで通知オン
                  </span>
                  <button
                    className="inline-flex h-9 items-center gap-2 rounded-md border border-border-default px-3 text-xs font-semibold text-text-secondary transition-colors hover:bg-hover hover:text-text-primary disabled:opacity-40"
                    disabled={busy}
                    onClick={() => void handleUnsubscribe()}
                    type="button"
                  >
                    <BellOff aria-hidden className="h-3.5 w-3.5" />
                    通知をオフにする
                  </button>
                  <button
                    className="inline-flex h-9 items-center rounded-md border border-border-default px-3 text-xs font-semibold text-text-secondary transition-colors hover:bg-hover hover:text-text-primary disabled:opacity-40"
                    disabled={busy || !panel.serverConfigured}
                    onClick={() => void handleTest()}
                    type="button"
                  >
                    テスト通知を送る
                  </button>
                </>
              ) : (
                <button
                  className="inline-flex h-9 items-center gap-2 rounded-md bg-brand px-4 text-xs font-semibold text-brand-foreground transition-colors hover:bg-brand-hover disabled:opacity-40"
                  disabled={busy || panel.permission === "denied"}
                  onClick={() => void handleSubscribe()}
                  type="button"
                >
                  <Bell aria-hidden className="h-3.5 w-3.5" />
                  {busy ? "設定しています…" : "通知を有効にする"}
                </button>
              )}
            </div>

            {!panel.serverConfigured && (
              <p className="text-[11px] leading-4 text-text-muted">
                サーバー側のプッシュ設定（VAPID キー）が未設定のため、通知はまだ届きません。
              </p>
            )}
          </div>
        )}
      </div>
    </section>
  )
}
