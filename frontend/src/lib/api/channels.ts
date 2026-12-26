import type { FocusLog } from "@/types/focus"
import type { Channel, ChannelFormValues, ChannelMembership, MemoChannel, OpenChannel } from "@/types/channel"
import type { MemoRecord } from "@/lib/api/memos"
import { apiFetch } from "@/lib/api/client"
import { resolveConfiguredApiBaseUrl } from "@/lib/api/api-routing"

export async function fetchChannels(params?: { pinned?: boolean }): Promise<Channel[]> {
  const search = new URLSearchParams()
  if (typeof params?.pinned === "boolean") {
    search.set("pinned", String(params.pinned))
  }

  const data = await apiFetch<{ data: Channel[] }>(`/api/v1/channels?${search.toString()}`, {
    cache: "no-store",
  })

  return data.data
}

export async function fetchOpenChannels(page = 1): Promise<{
  data: OpenChannel[]
  meta: { total: number; page: number; per_page: number }
}> {
  return apiFetch<{
    data: OpenChannel[]
    meta: { total: number; page: number; per_page: number }
  }>(`/api/v1/open-channels?page=${page}`, {
    cache: "no-store",
  })
}

export async function joinOpenChannel(
  slug: string,
): Promise<{ channel: { slug: string; name: string }; already_member: boolean }> {
  return apiFetch(`/api/v1/open-channels/${encodeURIComponent(slug)}/join`, { method: "POST" })
}

export async function leaveChannel(slug: string): Promise<void> {
  await apiFetch<void>(`/api/v1/channels/${encodeURIComponent(slug)}/membership`, {
    method: "DELETE",
  })
}

export async function fetchChannel(slug: string): Promise<Channel> {
  const data = await apiFetch<{ data: Channel }>(`/api/v1/channels/${slug}`, {
    cache: "no-store",
  })

  return data.data
}

export async function createChannel(values: ChannelFormValues): Promise<Channel> {
  const data = await apiFetch<{ data: Channel }>("/api/v1/channels", {
    method: "POST",
    body: JSON.stringify({ channel: values }),
  })

  return data.data
}

export async function updateChannel(
  slug: string,
  values: Partial<ChannelFormValues>,
): Promise<Channel> {
  const data = await apiFetch<{ data: Channel }>(`/api/v1/channels/${slug}`, {
    method: "PATCH",
    body: JSON.stringify({ channel: values }),
  })

  return data.data
}

export async function deleteChannel(slug: string): Promise<void> {
  await apiFetch<void>(`/api/v1/channels/${slug}`, {
    method: "DELETE",
  })
}

export async function toggleChannelPin(slug: string, pinned: boolean): Promise<Channel> {
  const data = await apiFetch<{ data: Channel }>(`/api/v1/channels/${slug}/pin`, {
    method: "PATCH",
    body: JSON.stringify({ pinned }),
  })

  return data.data
}

export async function reorderChannels(slugs: string[]): Promise<Channel[]> {
  const data = await apiFetch<{ data: Channel[] }>("/api/v1/channels/reorder", {
    method: "PATCH",
    body: JSON.stringify({ channel_slugs: slugs }),
  })

  return data.data
}

export async function fetchChannelMemos(slug: string): Promise<{
  data: MemoRecord[]
  meta: { total: number; page: number; per_page: number }
}> {
  return apiFetch<{
    data: MemoRecord[]
    meta: { total: number; page: number; per_page: number }
  }>(`/api/v1/channels/${slug}/memos`, {
    cache: "no-store",
  })
}

export async function assignChannels(memoId: string, channelIds: number[]): Promise<MemoChannel[]> {
  const data = await apiFetch<{ data: MemoChannel[] }>(`/api/v1/memos/${memoId}/channels`, {
    method: "POST",
    body: JSON.stringify({ channel_ids: channelIds }),
  })

  return data.data
}

export async function removeChannel(memoId: string, channelId: number): Promise<void> {
  await apiFetch<void>(`/api/v1/memos/${memoId}/channels/${channelId}`, {
    method: "DELETE",
  })
}

export async function fetchChannelMembers(slug: string): Promise<ChannelMembership[]> {
  const data = await apiFetch<{ data: ChannelMembership[] }>(`/api/v1/channels/${slug}/members`, {
    cache: "no-store",
  })
  return data.data
}

export async function addChannelMember(
  slug: string,
  person: { username?: string; public_id?: string },
): Promise<ChannelMembership> {
  const data = await apiFetch<{ data: ChannelMembership }>(`/api/v1/channels/${slug}/members`, {
    method: "POST",
    body: JSON.stringify(person),
  })
  return data.data
}

export async function removeChannelMember(slug: string, userId: string): Promise<void> {
  await apiFetch<void>(`/api/v1/channels/${slug}/members/${userId}`, {
    method: "DELETE",
  })
}

export interface ChannelInvite {
  token: string
  created_at: string
}

export interface ChannelInvitePreview {
  token: string
  channel: {
    slug: string
    name: string
    description: string
    owner_name: string
  }
}

export async function createChannelInvite(slug: string): Promise<ChannelInvite> {
  return (await apiFetch<{ invite: ChannelInvite }>(`/api/v1/channels/${slug}/invite`, { method: "POST" })).invite
}

export async function fetchManagedChannelInvite(slug: string): Promise<ChannelInvite | null> {
  return (await apiFetch<{ invite: ChannelInvite | null }>(`/api/v1/channels/${slug}/invite`)).invite
}

export async function deleteChannelInvite(slug: string): Promise<void> {
  await apiFetch<void>(`/api/v1/channels/${slug}/invite`, { method: "DELETE" })
}

export async function fetchChannelInvitePreview(token: string): Promise<ChannelInvitePreview> {
  const path = `/api/v1/channel-invites/${encodeURIComponent(token)}`
  const response = await fetch(`${resolveConfiguredApiBaseUrl(path)}${path}`, { cache: "no-store" })
  if (!response.ok) throw new Error(response.status === 404 ? "招待リンクが無効です" : "招待情報を取得できませんでした")
  return (await response.json() as { invite: ChannelInvitePreview }).invite
}

export async function joinChannelInvite(
  token: string,
): Promise<{ channel: { slug: string; name: string }; already_member: boolean }> {
  return apiFetch(`/api/v1/channel-invites/${encodeURIComponent(token)}/join`, { method: "POST" })
}

export async function fetchChannelFocusLogs(slug: string): Promise<FocusLog[]> {
  const response = await apiFetch<{ data: FocusLog[] }>(`/api/v1/channels/${encodeURIComponent(slug)}/focus_logs`, {
    cache: "no-store",
  })
  return response.data
}

export async function deleteChannelFocusLog(slug: string, id: string): Promise<void> {
  await apiFetch<void>(`/api/v1/channels/${encodeURIComponent(slug)}/focus_logs/${id}`, { method: "DELETE" })
}
