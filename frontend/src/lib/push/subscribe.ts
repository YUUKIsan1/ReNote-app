import {
  createPushSubscription,
  deletePushSubscription,
  fetchPushSubscriptions,
} from "@/lib/api/push-subscriptions"
import {
  PUSH_SERVICE_WORKER_SCOPE,
  pushServiceWorkerRegistration,
} from "@/lib/push/service-worker-registration"

export class PushPermissionDeniedError extends Error {
  constructor() {
    super("ブラウザで通知がブロックされています")
    this.name = "PushPermissionDeniedError"
  }
}

export function isPushSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    "serviceWorker" in navigator &&
    "PushManager" in window &&
    "Notification" in window
  )
}

export function vapidPublicKey(): string | null {
  const key = process.env.NEXT_PUBLIC_WEB_PUSH_VAPID_KEY
  return key && key.length > 0 ? key : null
}

function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4)
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/")
  const rawData = window.atob(base64)
  const outputArray = new Uint8Array(rawData.length)
  for (let i = 0; i < rawData.length; i += 1) {
    outputArray[i] = rawData.charCodeAt(i)
  }
  return outputArray
}

export async function currentPushSubscription(): Promise<PushSubscription | null> {
  if (!isPushSupported()) return null
  const registration = await navigator.serviceWorker.getRegistration(PUSH_SERVICE_WORKER_SCOPE)
  if (!registration) return null
  return registration.pushManager.getSubscription()
}

export async function subscribeToPushNotifications(): Promise<void> {
  const key = vapidPublicKey()
  if (!key) {
    throw new Error("プッシュ通知が未設定です（VAPID 公開鍵がありません）")
  }

  const permission = await Notification.requestPermission()
  if (permission !== "granted") {
    throw new PushPermissionDeniedError()
  }

  const registration = await pushServiceWorkerRegistration()
  const subscription = await registration.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: urlBase64ToUint8Array(key) as BufferSource,
  })
  const json = subscription.toJSON()
  if (!json.endpoint || !json.keys?.p256dh || !json.keys.auth) {
    throw new Error("購読情報を取得できませんでした")
  }

  await createPushSubscription({
    endpoint: json.endpoint,
    keys: { p256dh: json.keys.p256dh, auth: json.keys.auth },
  })
}

export async function unsubscribeFromPushNotifications(): Promise<void> {
  const subscription = await currentPushSubscription()
  if (!subscription) return

  const endpoint = subscription.endpoint
  await subscription.unsubscribe().catch(() => {})

  const { subscriptions } = await fetchPushSubscriptions()
  const record = subscriptions.find((entry) => entry.endpoint === endpoint)
  if (record) {
    await deletePushSubscription(record.id)
  }
}
