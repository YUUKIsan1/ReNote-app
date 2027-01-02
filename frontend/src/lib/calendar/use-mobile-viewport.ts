"use client"

import { useEffect, useState } from "react"

export function useMobileCalendarViewport() {
  const [matches, setMatches] = useState(false)
  useEffect(() => {
    const query = window.matchMedia("(max-width: 767px)")
    const update = () => setMatches(query.matches)
    update()
    query.addEventListener("change", update)
    return () => query.removeEventListener("change", update)
  }, [])
  return matches
}
