export interface FollowPerson {
  id: string
  username?: string
  public_id?: string
  initials: string
}

export type FollowRelationStatus = "self" | "none" | "following"

export interface FollowRelation {
  status: FollowRelationStatus
  followee_id?: string
  peer?: Omit<FollowPerson, "id">
}

export interface FollowRecord {
  id: string
  created_at: string
  user: FollowPerson
}

export interface FollowNetwork {
  following: FollowPerson[]
  followers: FollowPerson[]
}
