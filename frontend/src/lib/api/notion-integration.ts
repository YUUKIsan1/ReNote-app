import { apiFetch } from "@/lib/api/client"
import type {
  ConnectNotionInput,
  NotionConnection,
  NotionOAuthStart,
  NotionPushResult,
  NotionSyncResult,
  UpdateNotionConnectionInput,
} from "@/types/notion-integration"

export async function fetchNotionConnection(): Promise<NotionConnection> {
  const data = await apiFetch<{ notion_connection: NotionConnection }>(
    "/api/v1/integrations/notion/connection",
    { cache: "no-store" },
  )

  return data.notion_connection
}

export async function connectNotion(input: ConnectNotionInput): Promise<NotionConnection> {
  const data = await apiFetch<{ notion_connection: NotionConnection }>(
    "/api/v1/integrations/notion/connection",
    {
      method: "POST",
      body: JSON.stringify({ notion_connection: input }),
    },
  )

  return data.notion_connection
}

export async function updateNotionConnection(
  input: UpdateNotionConnectionInput,
): Promise<NotionConnection> {
  const data = await apiFetch<{ notion_connection: NotionConnection }>(
    "/api/v1/integrations/notion/connection",
    {
      method: "PATCH",
      body: JSON.stringify({ notion_connection: input }),
    },
  )

  return data.notion_connection
}

export async function disconnectNotion(): Promise<NotionConnection> {
  const data = await apiFetch<{ notion_connection: NotionConnection }>(
    "/api/v1/integrations/notion/connection",
    { method: "DELETE" },
  )

  return data.notion_connection
}

export async function startNotionOAuth(): Promise<NotionOAuthStart> {
  const data = await apiFetch<{ notion_oauth: NotionOAuthStart }>(
    "/api/v1/integrations/notion/oauth/start",
    { method: "POST" },
  )

  return data.notion_oauth
}

export async function completeNotionOAuth(code: string, state: string): Promise<NotionConnection> {
  const data = await apiFetch<{ notion_connection: NotionConnection }>(
    "/api/v1/integrations/notion/oauth/callback",
    {
      method: "POST",
      body: JSON.stringify({ notion_oauth: { code, state } }),
    },
  )

  return data.notion_connection
}

export async function syncNotionNow(): Promise<NotionSyncResult> {
  const data = await apiFetch<{ notion_sync: NotionSyncResult }>(
    "/api/v1/integrations/notion/sync",
    { method: "POST" },
  )

  return data.notion_sync
}

export async function pushNotionDocument(documentId: string): Promise<NotionPushResult> {
  const data = await apiFetch<{ notion_push: NotionPushResult }>(
    "/api/v1/integrations/notion/push",
    {
      method: "POST",
      body: JSON.stringify({ notion_push: { document_id: documentId } }),
    },
  )

  return data.notion_push
}
