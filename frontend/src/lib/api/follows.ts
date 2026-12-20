import type { FollowNetwork, FollowPerson, FollowRecord, FollowRelation } from "@/types/follows"
import type { SearchablePerson } from "@/types/people"
import { apiFetch } from "@/lib/api/client"

export async function fetchFollowing(): Promise<FollowPerson[]> {
  const data = await apiFetch<{ following: FollowPerson[] }>("/api/v1/follows/following", {
    cache: "no-store",
  })
  return data.following
}

export async function fetchFollowers(): Promise<FollowPerson[]> {
  const data = await apiFetch<{ followers: FollowPerson[] }>("/api/v1/follows/followers", {
    cache: "no-store",
  })
  return data.followers
}

export async function fetchFollowNetwork(): Promise<FollowNetwork> {
  const [following, followers] = await Promise.all([fetchFollowing(), fetchFollowers()])
  return { following, followers }
}

export async function fetchFollowRecommendations(): Promise<SearchablePerson[]> {
  const data = await apiFetch<{ recommendations: SearchablePerson[] }>("/api/v1/follows/recommendations", {
    cache: "no-store",
  })
  return data.recommendations
}

export async function createFollow(input: {
  public_id?: string
  username?: string
}): Promise<FollowRecord> {
  const data = await apiFetch<{ follow: FollowRecord }>("/api/v1/follows", {
    method: "POST",
    body: JSON.stringify(input),
  })
  return data.follow
}

export async function deleteFollow(followeeId: string): Promise<void> {
  await apiFetch<void>(`/api/v1/follows/${followeeId}`, {
    method: "DELETE",
  })
}

export async function searchFollowCandidates(query: string): Promise<Array<Omit<FollowPerson, "id">>> {
  const params = new URLSearchParams({ q: query })
  const data = await apiFetch<{ results: Array<Omit<FollowPerson, "id">> }>(
    `/api/v1/follows/search?${params.toString()}`,
    { cache: "no-store" },
  )
  return data.results
}

export async function fetchFollowRelation(username: string): Promise<FollowRelation> {
  const query = new URLSearchParams({ username })
  const data = await apiFetch<{ relation: FollowRelation }>(
    `/api/v1/follows/relation?${query.toString()}`,
    { cache: "no-store" },
  )
  return data.relation
}
