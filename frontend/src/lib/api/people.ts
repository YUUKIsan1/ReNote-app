import { apiFetch } from "@/lib/api/client"
import type { Person } from "@/types/people"

export async function searchPeople(query: string): Promise<Person[]> {
  const params = new URLSearchParams({ q: query })
  const data = await apiFetch<{ results: Person[] }>(`/api/v1/people/search?${params.toString()}`, {
    cache: "no-store",
  })
  return data.results
}
