export interface Person {
  id: string
  username?: string
  public_id?: string
  display_name?: string
  initials: string
}

export type SearchablePerson = Omit<Person, "id">

/** Calendar participant candidate (follow-based; key name is legacy). */
export interface PeopleConnection {
  id: string
  connected_at: string
  user: Person
}
