import { useState } from "react"

/** Keep creation refreshes separate from clearing the creation notice. */
export function useTaskCreationKey(createdId: string | null) {
  const [creationKey, setCreationKey] = useState(createdId || null)
  // A new creation changes the key; removing `created` only hides its notice.
  if (createdId && createdId !== creationKey) setCreationKey(createdId)
  return creationKey
}
