import { apiFetch } from "@/lib/api/client"

export type PushSubscriptionRecord = {
  id: number
  endpoint: string
  created_at: string
}

export type PushSubscriptionList = {
  subscriptions: PushSubscriptionRecord[]
  configured: boolean
}

export async function fetchPushSubscriptions(): Promise<PushSubscriptionList> {
  return apiFetch<PushSubscriptionList>("/api/v1/push_subscriptions", {
    cache: "no-store",
  })
}

export async function createPushSubscription(subscription: {
  endpoint: string
  keys: { p256dh: string; auth: string }
}): Promise<PushSubscriptionRecord> {
  const data = await apiFetch<{ subscription: PushSubscriptionRecord }>("/api/v1/push_subscriptions", {
    method: "POST",
    body: JSON.stringify({ subscription }),
  })
  return data.subscription
}

export async function deletePushSubscription(id: number): Promise<void> {
  await apiFetch(`/api/v1/push_subscriptions/${id}`, {
    method: "DELETE",
  })
}

export async function sendTestPushNotification(): Promise<{ delivered: number; failed: number }> {
  return apiFetch<{ delivered: number; failed: number }>("/api/v1/push_subscriptions/test", {
    method: "POST",
  })
}
