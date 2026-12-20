export interface NotionConnection {
  connected: boolean
  sync_enabled: boolean
  database_id: string | null
  workspace_id: string | null
  workspace_name: string | null
  last_synced_at: string | null
  last_sync_error: string | null
}

export interface NotionSyncResult {
  synced_count: number
  created_count: number
  updated_count: number
  skipped_count: number
  truncated_count: number
  notion_connection: NotionConnection
}

export interface ConnectNotionInput {
  access_token: string
  database_id?: string
  sync_enabled?: boolean
}

export interface UpdateNotionConnectionInput {
  database_id?: string
  sync_enabled?: boolean
}

export interface NotionOAuthStart {
  authorization_url: string
  state: string
}

export interface NotionPushResult {
  document_id: string
  notion_page_id: string
  notion_database_id: string
  notion_url: string
  pushed_at: string
}
